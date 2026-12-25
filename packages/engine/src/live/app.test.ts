import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Agent, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { liveConfig } from "../config.js";
import { generate } from "../generator/generate.js";
import { dryDocuments, dryMeko } from "../meko/dry.js";
import type { Case } from "../runner/cases.js";
import { type Answer, CallerError, type Reply } from "../runner/engine.js";
import type { Decision, Journal } from "../runner/journal.js";
import type { Mode } from "../runner/modes.js";
import { replayStream, worldAround } from "../runner/replay.js";
import { openStore } from "../store/store.js";
import type { TripwireEvent } from "../types.js";
import { liveApp } from "./app.js";
import { closed } from "./closing.js";
import { jsonLog, type Log } from "./log.js";
import { LateError, liveEngine, openService, type Service } from "./service.js";

const { events, labels, accounts } = generate(42);
const [KEY, NEXT_KEY] = ["k".repeat(32), "n".repeat(32)];
const NO_LINES: Log = { info: assert.fail, error: assert.fail };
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
  const server = serve({ fetch: liveApp({ service, mode: "enforce", keys: [KEY], log: NO_LINES, now: () => clock }).fetch, hostname: "127.0.0.1", port: 0 });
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
  const drafts = journal.cases!.filter((c) => c.status === "draft").length;
  assert.ok(drafts > 0);
  assert.deepEqual(await service.waiting(), { cases: drafts, codes: 0, unsent: journal.signals.length });
});

/** A service that does only what a test says: a call the test doesn't expect fails it. */
const only = (calls: Partial<Service>) => new Proxy(calls, { get: (does, call) => Reflect.get(does, call) ?? (() => assert.fail(`${String(call)} was called`)) }) as Service;
const login = events.find((e) => e.kind === "login")!;

test("P3: nothing gets in without a key, and each key opens it, so one can be replaced without a gap", async () => {
  const app = liveApp({ service: only({}), mode: "enforce", keys: [KEY, NEXT_KEY], log: NO_LINES });
  for (const wrong of ["", "Bearer", `Bearer ${KEY}x`, KEY, `Basic ${KEY}`, `Bearer ${KEY} ${KEY}`]) {
    for (const path of ["/v1/events", "/v1/outcomes", "/v1/accounts/acc_1", "/metrics", "/v1/nothing"]) {
      const res = await app.request(path, sending("POST", login, wrong));
      assert.deepEqual([res.status, await res.json()], [401, { error: "send an API key: Authorization: Bearer <key>" }], `${path} with "${wrong}"`);
    }
  }
  const open = liveApp({ service: only({ handle: async () => ({ answer: "ALLOW", action: "ALLOW", rules: [] }) }), mode: "enforce", keys: [KEY, NEXT_KEY], log: NO_LINES });
  for (const key of [KEY, NEXT_KEY]) {
    const res = await open.request("/v1/events", sending("POST", login, `Bearer ${key}`));
    assert.deepEqual([res.status, await res.json()], [200, { eventId: login.id, answer: "ALLOW", action: "ALLOW", rules: [] }]);
  }
});

test("P4: when Tripwire can't answer, the reply says what the app does meanwhile: a code before money or control moves, and nothing else waits", async () => {
  const silent = () => Promise.reject(new LateError("no answer within 800 ms"));
  const meanwhile = async (mode: Mode, path: string, body: unknown, method = "POST") => {
    const app = liveApp({ service: only({ handle: silent, resolve: silent, lost: silent, account: silent }), mode, keys: [KEY], log: { info() {}, error() {} } });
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
  const app = liveApp({ service, mode: "enforce", keys: [KEY], log: { info: assert.fail, error: (msg) => void logged.push(msg) } });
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

test("P6: the metrics count every request by its route, every answer, and what waits, and name no customer", async () => {
  let up = true;
  const waiting = async () => (up ? { cases: 3, codes: 2, unsent: 7 } : Promise.reject(new Error("the database is gone")));
  const handle = async (e: TripwireEvent): Promise<Reply> => {
    if (e.accountId === "acc_9") throw new CallerError("acc_9 isn't an account on record");
    return { answer: "ALLOW", action: e.kind === "login" ? "ALLOW" : "BLOCK", rules: [] };
  };
  const app = liveApp({ service: only({ handle, waiting, account: async () => {} }), mode: "shadow", keys: [KEY], sharing: true, log: NO_LINES });
  const metrics = async (of = app) => {
    const res = await of.request("/metrics", { headers: { authorization: `Bearer ${KEY}` } });
    assert.match(res.headers.get("content-type")!, /^text\/plain/);
    const text = await res.text();
    assert.match(text, /^((# (HELP|TYPE) \w+ .+|\w+(\{\w+="[^"\\]*"(,\w+="[^"\\]*")*\})? [\d.e+-]+)\n)+$/, "Prometheus's text format");
    assert.doesNotMatch(text, /acc_|evt_/);
    return new Map(text.split("\n").filter((line) => line && !line.startsWith("#")).map((line) => [line.slice(0, line.lastIndexOf(" ")), Number(line.slice(line.lastIndexOf(" ") + 1))]));
  };
  const reset = events.find((e) => e.kind === "password_reset")!;
  for (const e of [login, login, reset, { ...login, accountId: "acc_9" }, { ...login, ip: "here" }]) await app.request("/v1/events", sending("POST", e));
  await app.request("/v1/events", sending("POST", login, "Bearer wrong"));
  await app.request("/v1/accounts/acc_1", sending("PUT", { ...accounts[0]!, id: undefined }));
  await app.request("/v1/accounts/acc_1/nothing", sending("GET", undefined));
  await app.request("/health");
  const first = await metrics();
  const counted = (of: Map<string, number>, name: string) => Object.fromEntries([...of].filter(([k]) => k.startsWith(name)).map(([k, n]) => [k.slice(name.length), n]));
  assert.deepEqual(counted(first, "tripwire_requests_total"), { '{route="POST /v1/events",status="200"}': 3, '{route="POST /v1/events",status="409"}': 1,
    '{route="POST /v1/events",status="400"}': 1, '{route="POST /v1/events",status="401"}': 1, '{route="PUT /v1/accounts/:id",status="200"}': 1, '{route="GET /*",status="404"}': 1 });
  assert.deepEqual(counted(first, "tripwire_answers_total"), { '{action="ALLOW",answer="ALLOW"}': 2, '{action="BLOCK",answer="ALLOW"}': 1 });
  assert.deepEqual(["info{mode=\"shadow\"}", "database_up", "cases_waiting", "codes_waiting", "signals_unsent"].map((name) => first.get(`tripwire_${name}`)), [1, 1, 3, 2, 7]);
  const within = Object.values(counted(first, 'tripwire_request_seconds_bucket{route="POST /v1/events"'));
  assert.deepEqual([within.length, within.at(-1), first.get('tripwire_request_seconds_count{route="POST /v1/events"}')], [9, 6, 6]);
  assert.deepEqual(within, within.toSorted((a, b) => a - b), "each bucket holds the ones before it");
  up = false;
  const second = await metrics();
  assert.equal(second.get("tripwire_database_up"), 0);
  assert.deepEqual([second.has("tripwire_cases_waiting"), second.get('tripwire_requests_total{route="GET /metrics",status="200"}')], [false, 1], "the counts outlive the database");
  up = true;
  const third = await metrics(liveApp({ service: only({ waiting }), mode: "enforce", keys: [KEY], log: NO_LINES }));
  assert.deepEqual([third.get("tripwire_codes_waiting"), third.has("tripwire_signals_unsent")], [2, false], "without Meko, no signal waits for it");
});

test("P6: the health check needs no key, fails when the database does, and a crowd asking at once takes one turn", async () => {
  const [turns, logged]: [PromiseWithResolvers<{ cases: number; codes: number; unsent: number }>[], string[]] = [[], []];
  const waiting = () => (turns.push(Promise.withResolvers()), turns.at(-1)!.promise);
  const app = liveApp({ service: only({ waiting }), mode: "enforce", keys: [KEY], log: { info: assert.fail, error: (msg) => void logged.push(msg) } });
  const crowd = (n: number) => Promise.all(Array.from({ length: n }, async () => { const res = await app.request("/health"); return [res.status, await res.json()]; }));
  const well = crowd(50);
  await new Promise(setImmediate);
  assert.equal(turns.length, 1);
  turns[0]!.resolve({ cases: 1, codes: 1, unsent: 1 });
  assert.deepEqual(new Set((await well).map((r) => JSON.stringify(r))), new Set(['[200,{"ok":true}]']), "and it says nothing else");
  const ill = crowd(1);
  await new Promise(setImmediate);
  assert.equal(turns.length, 2, "the next one looks again");
  turns[1]!.reject(new LateError("no answer within 800 ms"));
  assert.equal((await ill)[0]![0], 503);
  assert.deepEqual(logged, ["GET /health failed: no answer within 800 ms"]);
});

test("P6: a stop answers what's being asked, then hangs up on everyone, whether they'd go on sending or say nothing more", async () => {
  const asked: PromiseWithResolvers<Reply>[] = [];
  const handle = () => (asked.push(Promise.withResolvers()), asked.at(-1)!.promise);
  const server = serve({ fetch: liveApp({ service: only({ handle }), mode: "enforce", keys: [KEY], log: NO_LINES }).fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const statuses: number[] = [];
  /** An app with one connection, which it keeps open: it sends its next event as soon as the last is answered, `times` at most, until nobody's there. */
  async function app(times: number) {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const { method, headers, body } = sending("POST", login) as { method: string; headers: Record<string, string>; body: string };
    const answered = () => new Promise<boolean>((done) => {
      const req = request({ agent, method, headers, port, path: "/v1/events" }, (res) => {
        statuses.push(res.statusCode!);
        res.resume().once("end", () => done(true));
      });
      req.once("error", () => done(false)).end(body);
    });
    while (times-- > 0 && (await answered())) await new Promise(setImmediate);
  }
  const { port } = server.address() as AddressInfo;
  const apps = [app(Infinity), app(Infinity), app(1)];
  while (asked.length < 3) await new Promise(setImmediate);
  let stopped = false;
  void closed(server).then(() => (stopped = true));
  const start = performance.now();
  while (!stopped) {
    for (const a of asked) a.resolve({ answer: "ALLOW", action: "ALLOW", rules: [] });
    await new Promise(setImmediate);
    assert.ok(performance.now() - start < 2_000, `it hasn't stopped after 2 s and ${statuses.length} answers`);
  }
  await Promise.all(apps);
  assert.deepEqual(new Set(statuses), new Set([200]));
  assert.ok(statuses.length >= 3 && statuses.length <= 5, `what each was asking, and at most one more from those who went on: ${statuses.length}`);
});

test("P6: a log line is one line of JSON, whatever is in the message", () => {
  const lines: string[] = [];
  const log = jsonLog((line) => lines.push(line));
  log.info("on");
  log.error('failed: "x"\n    at y');
  assert.ok(lines.every((line) => !line.includes("\n")));
  assert.deepEqual(lines.map((line) => JSON.parse(line)).map(({ at, ...rest }) => (assert.ok(!Number.isNaN(Date.parse(at))), rest)),
    [{ level: "info", msg: "on" }, { level: "error", msg: 'failed: "x"\n    at y' }]);
});

test("docs/live-api.md: its example, sent as it's written, gets the replies it shows", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const app = liveApp({ service: only(await liveEngine(store, { mode: "enforce" })), mode: "enforce", keys: [KEY], log: NO_LINES });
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
  assert.equal(liveConfig(env({})).host, "127.0.0.1", "no other computer reaches it until it's told to");
  assert.deepEqual(["", " ", "0.0.0.0"].map((host) => liveConfig(env({ TRIPWIRE_HOST: host })).host), ["127.0.0.1", "127.0.0.1", "0.0.0.0"]);
  for (const [bad, problem] of [[{ TRIPWIRE_API_KEYS: "" }, /TRIPWIRE_API_KEYS is missing/], [{ TRIPWIRE_API_KEYS: `${KEY},s3cret` }, /at least 32 characters/],
    [{ DATABASE_URL: "mysql://me:s3cret@db/x" }, /DATABASE_URL must be a postgres/], [{ DATABASE_URL: "postgres://me:s3cret@db:port/x" }, /DATABASE_URL must be a postgres/], [{ TRIPWIRE_MODE: "s3cret" }, /TRIPWIRE_MODE must be one of shadow, step-up, enforce/]] as const) {
    assert.throws(() => liveConfig(env(bad)), (err: Error) => problem.test(err.message) && !err.message.includes("s3cret"));
  }
});
