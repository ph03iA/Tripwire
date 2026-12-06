import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import { dryMeko } from "../meko/dry.js";
import type { Mcp } from "../meko/mcp.js";
import type { Case } from "../runner/cases.js";
import type { RunRecord } from "../runner/replay.js";
import { makeApp, type ReviewAnswer, type RunDetail, type RunSummary } from "./app.js";

const record = (runId: string, startedAt: string, extra: Partial<RunRecord> = {}): RunRecord => ({ runId, seed: 42, meko: "off", agents: "rules",
  status: "ok", startedAt, finishedAt: startedAt, events: 1999, findings: [], signals: [], decisions: [], denied: [], stepUps: [], ...extra });
const draft = (): Case => ({ accountId: "acc_1", closedBy: "l1", closedAt: "2026-11-05T10:01:00.000Z", reason: "stopped",
  indicators: { newDevice: true, payees: [], sequence: ["login"] }, keys: ["newDevice"], title: "Case acc_1: newDevice", wouldHaveMatched: [],
  draftedBy: "template", status: "draft", versions: { draft: ["h1"], report: ["h2"] } });
const learning = (meko: RunRecord["meko"]): Partial<RunRecord> => ({ meko, learning: { datapack: "tripwire-patterns-x", datapackId: "dp" },
  conversations: { run: "", ledger: "", cases: { acc_1: "c".repeat(32) } }, cases: [draft()] });

function runsDir(records: RunRecord[]) {
  const dir = mkdtempSync(join(tmpdir(), "tripwire-runs-"));
  for (const r of records) writeFileSync(join(dir, `${r.runId}.json`), JSON.stringify(r, null, 1) + "\n");
  return dir;
}

/** Each review connects afresh, as the server does, so each connection counts only its own calls; the dry store stays. */
function server(dir: string) {
  const mcp = dryMeko();
  const used = { connects: 0, logged: [] as Record<string, number>[] };
  const connect = async (): Promise<Mcp> => {
    used.connects++;
    const calls = new Map<string, number>();
    return { ...mcp, calls, call: (tool, args, op) => (calls.set(tool, (calls.get(tool) ?? 0) + 1), mcp.call(tool, args, op)) };
  };
  const app = makeApp({ runsDir: dir, connect, logUsage: (e) => void used.logged.push(e.mcp), now: () => new Date("2026-12-06T09:00:00.000Z") });
  return { app, mcp, used };
}

test("the run list: every run record in the folder, newest first, with its headline numbers; other files are left out", async () => {
  const dir = runsDir([record("42-off-a", "2026-12-05T10:00:00.000Z"), record("42-on-b", "2026-12-05T11:00:00.000Z", learning("on"))]);
  writeFileSync(join(dir, "quota.jsonl"), "{}\n");
  writeFileSync(join(dir, "half-written.json"), "{\"runId\": \"42-x\", \"deci");
  writeFileSync(join(dir, "not-a-run.json"), "{\"hello\": 1}");
  mkdirSync(join(dir, "spike"));
  const res = await server(dir).app.request("/api/runs");
  assert.equal(res.status, 200);
  const runs = await res.json() as RunSummary[];
  assert.deepEqual(runs.map((r) => [r.runId, r.meko, r.learning, r.decisions]), [["42-on-b", "on", true, 0], ["42-off-a", "off", false, 0]]);
  assert.equal(runs[0]!.metrics, undefined, "a run without metrics doesn't get them");
});

test("a run: its record and the stream rebuilt from its seed, gzipped when asked; an unknown ID or another path is 404", async () => {
  const dir = runsDir([record("42-off-a", "2026-12-05T10:00:00.000Z")]);
  const { app } = server(dir);
  const res = await app.request("/api/runs/42-off-a", { headers: { "accept-encoding": "gzip" } });
  assert.deepEqual([res.status, res.headers.get("content-encoding")], [200, "gzip"]);
  const { record: r, stream } = await new Response(res.body!.pipeThrough(new DecompressionStream("gzip"))).json() as RunDetail;
  const generated = generate(42);
  assert.deepEqual([r.runId, stream.seed, stream.events.length, stream.labels.length, stream.accounts.length],
    ["42-off-a", 42, generated.events.length, generated.labels.length, generated.accounts.length]);
  for (const path of ["/api/runs/42-off-b", "/api/runs/..%2F..%2Fpackage", "/api/runs/quota"]) assert.equal((await app.request(path)).status, 404, path);
});

test("only localhost: a request under another host name is refused (DNS rebinding)", async () => {
  const { app } = server(runsDir([]));
  assert.equal((await app.request("http://127.0.0.1:8787/api/runs")).status, 200);
  assert.equal((await app.request("http://tripwire.example/api/runs")).status, 403);
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  ({ method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173", ...headers }, body: JSON.stringify(body) });

test("L3: a person approves a live learning run's draft from the dashboard: promoted in Meko, the record written back, the calls logged", async () => {
  const dir = runsDir([record("42-on-live", "2026-12-05T11:00:00.000Z", learning("on"))]);
  const { app, mcp, used } = server(dir);
  const res = await app.request("/api/runs/42-on-live/cases/acc_1/review", post({ approve: true, reason: "the same browser as s1" }));
  assert.equal(res.status, 200);
  const { message, case: k } = await res.json() as ReviewAnswer;
  const memoryId = [...mcp.promoted.keys()][0]!;
  assert.equal(message, `case acc_1 approved: pattern ${memoryId} promoted in tripwire-patterns-x`);
  assert.deepEqual([k.status, k.review?.by, k.review?.reason, k.review?.at], ["approved", "person (dashboard)", "the same browser as s1", "2026-12-06T09:00:00.000Z"]);
  const saved = JSON.parse(readFileSync(join(dir, "42-on-live.json"), "utf8")) as RunRecord;
  assert.deepEqual(saved.cases![0], k);
  assert.deepEqual([used.connects, used.logged.length, used.logged[0]!.memory_promote], [1, 1, 1]);

  const again = await app.request("/api/runs/42-on-live/cases/acc_1/review", post({ approve: false }));
  assert.equal((await again.json() as ReviewAnswer).message, "case acc_1 was already approved by the person (dashboard), so nothing changed");
  assert.equal(used.logged.length, 1, "no Meko call, so nothing to log");
});

test("L3: a review is refused from another site, without JSON, with a bad body, for a run that isn't live learning, or an account without a case", async () => {
  const dir = runsDir([record("42-on-live", "2026-12-05T11:00:00.000Z", learning("on")), record("42-dry-x", "2026-12-05T10:00:00.000Z", learning("dry"))]);
  const { app, used } = server(dir);
  const before = readFileSync(join(dir, "42-on-live.json"), "utf8");
  const refused: [string, RequestInit, number][] = [
    ["/api/runs/42-on-live/cases/acc_1/review", post({ approve: true }, { origin: "https://evil.example" }), 403],
    ["/api/runs/42-on-live/cases/acc_1/review", post({ approve: true }, { origin: "null" }), 403],
    ["/api/runs/42-on-live/cases/acc_1/review", post({ approve: true }, { "content-type": "text/plain" }), 415],
    ["/api/runs/42-on-live/cases/acc_1/review", post({ approve: "yes" }), 400],
    ["/api/runs/42-on-live/cases/acc_1/review", post({ approve: true, reason: "x".repeat(501) }), 400],
    ["/api/runs/42-dry-x/cases/acc_1/review", post({ approve: true }), 409],
    ["/api/runs/42-on-live/cases/acc_9/review", post({ approve: true }), 404],
    ["/api/runs/42-on-nope/cases/acc_1/review", post({ approve: true }), 404],
  ];
  for (const [path, init, status] of refused) assert.equal((await app.request(path, init)).status, status, `${path} ${JSON.stringify(init.headers)} ${init.body}`);
  assert.equal(used.connects, 0, "no Meko connection");
  assert.equal(readFileSync(join(dir, "42-on-live.json"), "utf8"), before);
});

test("L3: a review that fails in Meko leaves the record as it was, and a missing key is a 503 naming the variable", async () => {
  const dir = runsDir([record("42-on-live", "2026-12-05T11:00:00.000Z", learning("on"))]);
  const before = readFileSync(join(dir, "42-on-live.json"), "utf8");
  const failing = dryMeko();
  const broken = makeApp({ runsDir: dir, logUsage: () => {}, connect: async () => ({ ...failing, call: async () => { throw new Error("memory_get_all: 500"); } }) });
  const res = await broken.request("/api/runs/42-on-live/cases/acc_1/review", post({ approve: true }));
  assert.deepEqual([res.status, await res.json()], [502, { error: "memory_get_all: 500" }]);
  assert.equal(readFileSync(join(dir, "42-on-live.json"), "utf8"), before);

  // serve.ts's connect reads the key before it returns a promise, so a missing key is thrown, not rejected: both are a 503.
  const missing = () => new Error("MEKO_API_KEY is missing: add it to .env");
  for (const connect of [async () => { throw missing(); }, () => { throw missing(); }]) {
    const keyless = makeApp({ runsDir: dir, logUsage: () => {}, connect });
    const answer = await keyless.request("/api/runs/42-on-live/cases/acc_1/review", post({ approve: true }));
    assert.deepEqual([answer.status, await answer.json()], [503, { error: "MEKO_API_KEY is missing: add it to .env" }]);
  }
});
