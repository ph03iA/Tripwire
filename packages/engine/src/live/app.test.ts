import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { liveConfig } from "../config.js";
import { generate } from "../generator/generate.js";
import { dryDocuments, dryMeko } from "../meko/dry.js";
import type { Case } from "../runner/cases.js";
import { type Answer, CallerError } from "../runner/engine.js";
import type { Decision, Journal } from "../runner/journal.js";
import type { Mode } from "../runner/modes.js";
import { replayStream, worldAround } from "../runner/replay.js";
import { openStore } from "../store/store.js";
import type { TripwireEvent } from "../types.js";
import { liveApp } from "./app.js";
import { LateError, liveEngine, openService, type Service } from "./service.js";

const { events, labels, accounts } = generate(42);
const [KEY, NEXT_KEY] = ["k".repeat(32), "n".repeat(32)];
const sending = (method: string, body: unknown, authorization = `Bearer ${KEY}`): RequestInit => ({ method, body: JSON.stringify(body), headers: { authorization } });

/** What a journal says whoever ran the engine: without a replay's quotes, searches, conversations and memory IDs, and how long a decision took. */
function whatHappened({ findings, denied, stepUps, boosts, decisions, cases }: Journal) {
  const decision = ({ eventId, trigger, action, risk, capped, signalsUsed, boosted, rulesApplied, reasoning, outcome, recovery }: Decision) =>
    ({ eventId, trigger, action, risk, capped, signalsUsed, boosted, rulesApplied, reasoning, outcome, recovery });
  const learned = ({ review, versions, ...c }: Case) => ({ ...c, by: review?.by, reason: review?.reason, at: review?.at, versions: [versions.draft.length, versions.report.length] });
  return JSON.parse(JSON.stringify({ findings, denied, stepUps, boosts, decisions: decisions.map(decision), cases: cases!.map(learned) }).replace(/ \(memory [\w-]+\)/g, ""));
}

test("P3: seed 42 sent over HTTP, every call twice at once, gets the decisions of a replay that shares signals and learns", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tripwire-live-"));
  const service = await openService({ database: join(dir, "db"), mode: "enforce" });
  let clock = new Date(0);
  const server = serve({ fetch: liveApp({ service, mode: "enforce", keys: [KEY], log: assert.fail, now: () => clock }).fetch, hostname: "127.0.0.1", port: 0 });
  t.after(async () => {
    server.close();
    await service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function twice(method: string, path: string, body: unknown): Promise<{ answer: Answer }> {
    const [first, second] = await Promise.all([1, 2].map(async () => {
      const res = await fetch(url + path, sending(method, body));
      return [res.status, await res.json()] as const;
    }));
    assert.deepEqual(first, second);
    assert.equal(first![0], 200, JSON.stringify(first));
    return first![1];
  }
  for (const { id, ...profile } of accounts) await twice("PUT", `/v1/accounts/${id}`, profile);
  const at = (time: string) => (clock = new Date(time));
  const outcome = (eventId: string, what: string) => twice("POST", "/v1/outcomes", { eventId, outcome: what });
  const world = worldAround({
    handle: async (e) => (at(e.ts), (await twice("POST", "/v1/events", e)).answer),
    resolve: async (id, passed) => (await outcome(id, passed ? "code_passed" : "code_failed")).answer,
    lost: async (id, reportedAt) => (at(reportedAt), void (await outcome(id, "lost"))),
  }, (id) => labels.find((l) => l.eventId === id)!);
  for (const e of events) await world.play(e);
  await world.reportLosses(Infinity);

  const replayed = await replayStream({ seed: 42, events, labels, accounts }, { mode: "dry", mcp: dryMeko(), datapacks: { signals: "s", patterns: "p" },
    documents: dryDocuments(), wait: async () => {}, learning: { datapackName: "p" } });
  assert.equal(replayed.error, undefined);
  const journal = await service.journal();
  assert.deepEqual(whatHappened(journal), whatHappened(replayed));
  assert.ok(journal.decisions.length > 10 && journal.cases!.length > 5 && journal.denied.length > 10, "the stream has something of everything");
});

/** A service that does only what a test says: a call the test doesn't expect fails it. */
const only = (calls: Partial<Service>) => new Proxy(calls, { get: (does, call) => Reflect.get(does, call) ?? (() => assert.fail(`${String(call)} was called`)) }) as Service;
const login = events.find((e) => e.kind === "login")!;

test("P3: nothing gets in without a key, and each key opens it, so one can be replaced without a gap", async () => {
  const app = liveApp({ service: only({}), mode: "enforce", keys: [KEY, NEXT_KEY], log: assert.fail });
  for (const wrong of ["", "Bearer", `Bearer ${KEY}x`, KEY, `Basic ${KEY}`, `Bearer ${KEY} ${KEY}`]) {
    for (const path of ["/v1/events", "/v1/outcomes", "/v1/accounts/acc_1", "/v1/nothing"]) {
      const res = await app.request(path, sending("POST", login, wrong));
      assert.deepEqual([res.status, await res.json()], [401, { error: "send an API key: Authorization: Bearer <key>" }], `${path} with "${wrong}"`);
    }
  }
  const open = liveApp({ service: only({ handle: async () => ({ answer: "ALLOW", action: "ALLOW", rules: [] }) }), mode: "enforce", keys: [KEY, NEXT_KEY], log: assert.fail });
  for (const key of [KEY, NEXT_KEY]) {
    const res = await open.request("/v1/events", sending("POST", login, `Bearer ${key}`));
    assert.deepEqual([res.status, await res.json()], [200, { eventId: login.id, answer: "ALLOW", action: "ALLOW", rules: [] }]);
  }
});

test("P4: when Tripwire can't answer, the reply says what the app does meanwhile: a code before money or control moves, and nothing else waits", async () => {
  const silent = () => Promise.reject(new LateError("no answer within 800 ms"));
  const meanwhile = async (mode: Mode, path: string, body: unknown, method = "POST") => {
    const app = liveApp({ service: only({ handle: silent, resolve: silent, lost: silent, account: silent }), mode, keys: [KEY], log: () => {} });
    const res = await app.request(path, sending(method, body));
    const { error, ...rest } = await res.json() as { error: string };
    assert.deepEqual([res.status, res.headers.get("retry-after"), error], [503, "1", "no answer yet: send it again"]);
    return rest;
  };
  const one = (kind: TripwireEvent["kind"], change = {}) => ({ ...events.find((e) => e.kind === kind)!, ...change });
  const charge = (amountMinor: number) => one("transaction", { type: "card_charge", amountMinor });
  const needsCode = [one("password_reset"), one("account_change"), one("transaction", { type: "payout" }), one("transaction", { type: "transfer" }), charge(1_000_000)];
  const goesOn = [login, one("login", { success: false }), one("support_contact"), charge(999_999)];
  for (const [mode, answer] of [["enforce", "STEP_UP"], ["step-up", "STEP_UP"], ["shadow", "ALLOW"]] as const) {
    for (const e of needsCode) assert.deepEqual(await meanwhile(mode, "/v1/events", e), { eventId: e.id, answer }, `${mode}: ${e.kind}`);
    for (const e of goesOn) assert.deepEqual(await meanwhile(mode, "/v1/events", e), { eventId: e.id, answer: "ALLOW" }, `${mode}: ${e.kind}`);
  }
  assert.deepEqual(await meanwhile("enforce", "/v1/outcomes", { eventId: "evt_1", outcome: "code_passed" }), { eventId: "evt_1", answer: "ALLOW" });
  assert.deepEqual(await meanwhile("enforce", "/v1/outcomes", { eventId: "evt_1", outcome: "code_failed" }), { eventId: "evt_1", answer: "REFUSED" });
  assert.deepEqual(await meanwhile("enforce", "/v1/outcomes", { eventId: "evt_1", outcome: "lost" }), {});
  assert.deepEqual(await meanwhile("enforce", "/v1/accounts/acc_1", { ...accounts[0]!, id: undefined }, "PUT"), {});
});

test("P3: a caller's mistake is a 4xx that says what's wrong, and any other failure a 503 that says to send it again", async () => {
  const logged: string[] = [];
  const service = only({ account: () => Promise.reject(new Error("the database is gone")), handle: async (e: TripwireEvent) => { throw e.accountId === "acc_9" ? new CallerError("acc_9 isn't an account on record") : new Error("the connection was lost"); } });
  const app = liveApp({ service, mode: "enforce", keys: [KEY], log: (line) => logged.push(line) });
  const ask = async (path: string, init: RequestInit) => {
    const res = await app.request(path, init);
    return [res.status, await res.json()];
  };
  const headers = { authorization: `Bearer ${KEY}` };
  assert.deepEqual(await ask("/v1/events", { method: "POST", headers, body: "{" }), [400, { error: "the body must be JSON" }]);
  assert.deepEqual(await ask("/v1/events", { method: "POST", headers }), [400, { error: "the body must be JSON" }]);
  assert.deepEqual(await ask("/v1/events", sending("POST", { ...login, ip: "here" })), [400, { error: "ip must be an IP address" }]);
  assert.deepEqual(await ask("/v1/events", sending("POST", { ...login, userAgent: "x".repeat(300_000) })), [413, { error: "send at most 256 KB" }]);
  assert.deepEqual(await ask("/v1/events", sending("POST", { ...login, accountId: "acc_9" })), [409, { error: "acc_9 isn't an account on record" }]);
  assert.deepEqual(await ask("/v1/accounts/acc_9", sending("POST", {})), [404, { error: "no such route" }]);
  assert.deepEqual(logged, [], "a caller's mistake is the caller's to know about");
  const failed = await app.request("/v1/events", sending("POST", login));
  assert.deepEqual([failed.status, await failed.json()], [503, { error: "no answer yet: send it again", eventId: login.id, answer: "ALLOW" }]);
  await app.request("/v1/accounts/acc_9", sending("PUT", { ...accounts[0]!, id: undefined }));
  assert.deepEqual(logged, ["POST /v1/events failed: the connection was lost", "PUT /v1/accounts/:id failed: the database is gone"], "and no customer's ID");
});

test("docs/live-api.md: its example, sent as it's written, gets the replies it shows", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const app = liveApp({ service: only(await liveEngine(store, { mode: "enforce" })), mode: "enforce", keys: [KEY], log: assert.fail });
  const guide = readFileSync(new URL("../../../../docs/live-api.md", import.meta.url), "utf8");
  const [customer, event, reply, outcome, after] = [...guide.matchAll(/```json\n(.*?)```/gs)].map(([, json]) => JSON.parse(json!));
  const send = async (method: string, path: string, body: unknown) => (await app.request(path, sending(method, body))).json();
  assert.deepEqual(await send("PUT", "/v1/accounts/acc_1", customer), { accountId: "acc_1" });
  assert.deepEqual(await send("POST", "/v1/events", event), reply);
  assert.deepEqual(await send("POST", "/v1/outcomes", outcome), after);
});

test("the live API's settings: keys long enough to be keys, a database, and no value ever in a message", () => {
  const env = (more: Record<string, string>) => ({ TRIPWIRE_API_KEYS: KEY, ...more });
  assert.deepEqual(liveConfig(env({ TRIPWIRE_API_KEYS: ` ${KEY}, ${NEXT_KEY},` })).keys, [KEY, NEXT_KEY]);
  assert.match(liveConfig(env({})).database, /live-db$/);
  assert.equal(liveConfig(env({})).mode, "shadow", "it stops nobody until it's told to");
  assert.equal(liveConfig(env({ TRIPWIRE_MODE: " enforce " })).mode, "enforce");
  assert.equal(liveConfig(env({ DATABASE_URL: "postgres://me:pass@db/tripwire" })).database, "postgres://me:pass@db/tripwire");
  for (const [bad, problem] of [[{ TRIPWIRE_API_KEYS: "" }, /TRIPWIRE_API_KEYS is missing/], [{ TRIPWIRE_API_KEYS: `${KEY},s3cret` }, /at least 32 characters/],
    [{ DATABASE_URL: "mysql://me:s3cret@db/x" }, /DATABASE_URL must be a postgres/], [{ TRIPWIRE_MODE: "s3cret" }, /TRIPWIRE_MODE must be one of shadow, step-up, enforce/]] as const) {
    assert.throws(() => liveConfig(env(bad)), (err: Error) => problem.test(err.message) && !err.message.includes("s3cret"));
  }
});
