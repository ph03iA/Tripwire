import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mekoDatabase } from "../config.js";
import type { RunRecord } from "../runner/replay.js";
import { heldOutRuns, readRecords } from "./results.js";
import { ask, file, fileFinished, render, withRecord } from "./rule-record.js";

const repo = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));

/** In this process, and on a Postgres server when there's one (CI's is version 18, and the live one's 19), in temporary tables that go with the connection. */
const PLACES: [string, string | undefined][] = [["in this process", undefined]];
if (process.env.TEST_DATABASE_URL) {
  const server = new URL(process.env.TEST_DATABASE_URL);
  server.searchParams.set("options", "-c search_path=pg_temp");
  PLACES.push(["on a Postgres server", server.href]);
}

type Weighed = Record<string, number>;
/** A finished run on seed 1, from its decisions: what came of each, its risk, and the rules behind it with their own scores. */
function run(runId: string, startedAt: string, decisions: [outcome: string, risk: number, rules: Weighed, boosted?: Weighed][], extra: Partial<RunRecord> = {}): RunRecord {
  const ACTIONS: Record<string, string> = { allowed: "ALLOW", blocked: "BLOCK" };
  const keyed = (weighed: Weighed, i: number) => Object.fromEntries(Object.entries(weighed).map(([rule, score]) => [`e${i}/${rule}`, score]));
  return { runId, seed: 1, meko: "on", agents: "rules", status: "ok", startedAt,
    signals: decisions.flatMap(([, , rules], i) => Object.entries(rules).map(([ruleId, score]) => ({ eventId: `e${i}`, ruleId, score }))),
    decisions: decisions.map(([outcome, risk, rules, boosted], i) => ({ eventId: `e${i}`, ts: startedAt, action: ACTIONS[outcome] ?? "STEP_UP", outcome, risk,
      signalsUsed: Object.keys(keyed(rules, i)), ...(boosted && { boosted: keyed(boosted, i) }), conversationId: "c" })), ...extra } as unknown as RunRecord;
}
const counted = run("newest", "2027-01-02T00:00:00.000Z", [
  ["passed", 0.7, { half: 0.5, less: 0.4 }], // without `less` the risk is 0.5, which still asks; without `half` it isn't
  ["passed", 0.76, { less: 0.4, more: 0.4 }, { less: 0.6 }], // a boost after a loss made it ask (L7): at its own 0.4, `less` wouldn't look needed
  ["failed", 0.5, { half: 0.5 }],
  ["blocked", 0.85, { half: 0.5, more: 0.7 }],
  ["allowed", 0.4, { less: 0.4, quiet: 0.1 }],
]);

for (const [where, address] of PLACES) {
  test(`R9: ${where}, the held-out live runs give the answer in docs/results.md, however often they're filed`, async () => {
    const heldOut = heldOutRuns(readRecords(repo("recorded"))).map((s) => s.on);
    const answer = await withRecord(address, async (db) => {
      for (const r of [...heldOut, ...heldOut]) await file(db, r);
      return render(await ask(db));
    });
    assert.ok(readFileSync(repo("docs/results.md"), "utf8").includes(answer), `docs/results.md should have what npm run rule-record prints:\n${answer}`);
  });

  test(`R9: ${where}, a seed counts once, by its newest run with the rules agents, and a rule is needed when the others wouldn't have asked`, async () => {
    const stray = [["passed", 0.5, { stray: 0.5 }]] as Parameters<typeof run>[2];
    await withRecord(address, async (db) => {
      assert.deepEqual(await ask(db), { seeds: [], decisions: 0, customers: 0, stops: 0, rules: [] });
      await file(db, counted);
      await file(db, run("older", "2027-01-01T00:00:00.000Z", stray));
      await file(db, run("the AI agents'", "2027-01-03T00:00:00.000Z", stray, { agents: "llm" }));
      assert.deepEqual(await ask(db), { seeds: [1], decisions: 5, customers: 2, stops: 2, rules: [
        { rule: "less", customers: 2, needed: 1, stops: 0 },
        { rule: "half", customers: 1, needed: 1, stops: 2 },
        { rule: "more", customers: 1, needed: 0, stops: 1 },
      ] });
      await assert.rejects(file(db, { ...counted, runId: "broken", signals: [] }), /the decision on e0 weighs e0\/half, which isn't among its run's signals/);
    });
  });
}

test("R9: OFF opens nothing, a dry run stays in this process, and a live one goes where it's told, or says why it didn't", async (t) => {
  const never = () => assert.fail("it asked for the address");
  assert.equal(await fileFinished({ ...counted, meko: "off" }, never), undefined);
  assert.match((await fileFinished({ ...counted, meko: "dry" }, never))!, /^5 decisions filed in a Postgres in this process/);

  const dir = mkdtempSync(join(tmpdir(), "tripwire-rules-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const where = join(dir, "db");
  assert.match((await fileFinished(counted, () => where))!, /^5 decisions filed in Postgres \(AMP\)/);
  assert.equal((await withRecord(where, ask)).decisions, 5, "it's there for whoever asks next");

  for (const [address, problem] of [
    [() => mekoDatabase({}), /MEKO_DATABASE_URL is missing/],
    [() => "postgres://admin:s3cret@localhost:1/postgres", /ECONNREFUSED/], // at two addresses, where there's IPv6
  ] as const) {
    const said = (await fileFinished(counted, address))!;
    assert.match(said, /^decisions NOT filed in Postgres \(AMP\): /);
    assert.match(said, problem);
    assert.ok(!said.includes("s3cret"), said);
  }
  assert.match((await fileFinished({ ...counted, meko: "dry", signals: [] }, never))!, /^decisions NOT filed, and a live run's wouldn't be either: the decision on e0 weighs/);
});

test("R9: the server's certificate is always checked, whatever the address says, and a bad address isn't repeated", () => {
  const read = (MEKO_DATABASE_URL: string) => mekoDatabase({ MEKO_DATABASE_URL });
  assert.equal(read(" postgresql://admin:p%40ss@db.example:5432/postgres?sslmode=require "), "postgresql://admin:p%40ss@db.example:5432/postgres?sslmode=verify-full");
  assert.equal(read("postgres://admin@db.example/postgres?sslrootcert=C:/ca.crt"), "postgres://admin@db.example/postgres?sslrootcert=C%3A%2Fca.crt&sslmode=verify-full", "against the file it names");
  for (const bad of ["live-db", "https://admin:s3cret@db.example", "postgres://admin:s3cret@db.example:port"]) {
    assert.throws(() => read(bad), (err: Error) => /^MEKO_DATABASE_URL must be a postgres:\/\/ URL$/.test(err.message));
  }
});
