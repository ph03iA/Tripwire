import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hasClient } from "../agents/types.js";
import { liveConfig } from "../config.js";
import { generate } from "../generator/generate.js";
import { type Act, CallerError } from "../runner/engine.js";
import type { Lock } from "../runner/outcomes.js";
import { worldAround } from "../runner/replay.js";
import { openStore } from "../store/store.js";
import type { AccountProfile, TripwireEvent } from "../types.js";
import { hashOf, makePassword } from "./analysts.js";
import type { Slice } from "./desk.js";
import { type DeskDeps, deskApp } from "./desk-app.js";
import type { Log } from "./log.js";
import { liveEngine, type Service } from "./service.js";

const PASSWORDS = { asha: makePassword(), ben: makePassword() };
const TRIPWIRE_ANALYSTS = `asha:reviewer:${hashOf(PASSWORDS.asha)}, ben:viewer:${hashOf(PASSWORDS.ben)}`;
const { analysts } = liveConfig({ TRIPWIRE_API_KEYS: "k".repeat(32), TRIPWIRE_ANALYSTS });
const NOW = new Date("2026-12-25T09:00:00.000Z");
/** A service that does only what a test says: a call the test doesn't expect fails it. */
const only = (calls: Partial<Service>) => new Proxy(calls, { get: (does, call) => Reflect.get(does, call) ?? (() => assert.fail(`${String(call)} was called`)) }) as Service;
/** What's logged, with its level. Without a list, any line fails the test. */
const into = (lines?: string[]): Log => ({ info: (msg) => (lines ?? assert.fail(msg)).push(`info: ${msg}`), error: (msg) => (lines ?? assert.fail(msg)).push(`error: ${msg}`) });
const desk = (deps: Partial<DeskDeps> = {}) => deskApp({ service: only({}), analysts, mode: "shadow", log: into(), now: () => NOW, ...deps });
type App = ReturnType<typeof desk>;

const json = (method: string, body?: unknown, cookie = ""): RequestInit =>
  ({ method, headers: { cookie, "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
const reply = async (res: Response | Promise<Response>) => [(await res).status, await (await res).json()];
/** Signs in and returns the cookie a browser would send from then on. */
async function signedIn(app: App, name: keyof typeof PASSWORDS) {
  const res = await app.request("/desk/session", json("POST", { name, password: PASSWORDS[name] }));
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}
const approve = { do: "approve", accountId: "acc_1", reason: "called the customer" };

test("P5: nobody can read a case without signing in, or approve one without the reviewer role", async () => {
  const lines: string[] = [];
  const done: Act[] = [];
  const app = desk({ service: only({ act: async (a) => void done.push(a) }), log: into(lines) });
  const routes = app.routes.filter((r) => r.method !== "ALL" && !(r.method === "POST" && r.path === "/desk/session"));
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path}`).sort(),
    ["DELETE /desk/session", "GET /desk", "GET /desk/accounts/:id", "GET /desk/events/:id", "GET /desk/log", "GET /desk/session", "POST /desk/acts"]);
  for (const { method, path } of [...routes, { method: "GET", path: "/desk/nothing" }]) {
    for (const cookie of ["", "__Host-tripwire=", "__Host-tripwire=made-up", `tripwire=${PASSWORDS.asha}`]) {
      const asked = app.request(path.replace(":id", "acc_1"), json(method, method === "POST" ? approve : undefined, cookie));
      assert.deepEqual(await reply(asked), [401, { error: "sign in first" }], `${method} ${path} with "${cookie}"`);
    }
  }
  const [asha, ben] = [await signedIn(app, "asha"), await signedIn(app, "ben")];
  for (const what of ["approve", "reject", "retire"]) {
    assert.deepEqual(await reply(app.request("/desk/acts", json("POST", { ...approve, do: what }, ben))), [403, { error: "only a reviewer can do that" }]);
  }
  assert.deepEqual(await reply(app.request("/desk/acts", json("POST", { do: "reopen", deviceId: "dev_1", reason: "x" }, ben))), [403, { error: "only a reviewer can do that" }]);
  assert.deepEqual(done, []);
  assert.deepEqual(await reply(app.request("/desk/acts", json("POST", approve, asha))), [200, {}]);
  assert.deepEqual(done, [{ ...approve, by: "asha", at: NOW.toISOString() }], "under the name of whoever is signed in, whatever the page sends");
  assert.deepEqual(lines, ["info: asha signed in", "info: ben signed in"]);
});

test("P5: a session opens with a name and its password, and ends after 12 hours, on signing out, or when Tripwire restarts", async () => {
  let clock = NOW;
  const open = () => desk({ log: { info() {}, error() {} }, now: () => clock });
  const app = open();
  const who = (cookie: string, at = app) => reply(at.request("/desk/session", json("GET", undefined, cookie)));
  for (const [name, password] of [["asha", PASSWORDS.ben], ["asha", ""], ["nobody", PASSWORDS.asha], ["", ""], ["asha", hashOf(PASSWORDS.asha)]]) {
    const res = await app.request("/desk/session", json("POST", { name, password }));
    assert.equal(res.headers.get("set-cookie"), null);
    assert.deepEqual(await reply(res), [401, { error: "that name and password don't belong together" }], "the same whichever is wrong");
  }
  const res = await app.request("/desk/session", json("POST", { name: " Asha ", password: PASSWORDS.asha }));
  assert.match(res.headers.get("set-cookie")!, /^__Host-tripwire=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  assert.deepEqual(await reply(res), [200, { name: "asha", role: "reviewer", mode: "shadow" }]);
  const [first, second] = [await signedIn(app, "asha"), await signedIn(app, "asha")];
  assert.notEqual(first, second);
  assert.equal((await app.request("/desk/session", json("DELETE", undefined, first))).status, 200);
  assert.deepEqual([(await who(first))[0], (await who(second))[0]], [401, 200], "signing out ends that session only");
  clock = new Date(NOW.getTime() + 12 * 3_600_000 - 1);
  assert.equal((await who(second))[0], 200);
  clock = new Date(NOW.getTime() + 12 * 3_600_000);
  assert.equal((await who(second))[0], 401);
  assert.equal((await who(await signedIn(app, "ben"), open()))[0], 401);
});

test("P5: the desk takes only what it knows, tells its caller what's wrong, and logs a failure without a customer's ID", async (t) => {
  const pages = mkdtempSync(join(tmpdir(), "tripwire-pages-"));
  t.after(() => rmSync(pages, { recursive: true, force: true }));
  writeFileSync(join(pages, "live.html"), "<h1>the desk</h1>");
  const lines: string[] = [];
  const service = only({ act: () => Promise.reject(new CallerError("acc_1 has no draft waiting for a review")), read: () => Promise.reject(new Error("the database is gone")) });
  const app = desk({ service, pages, log: into(lines) });
  const page = await app.request("/");
  assert.deepEqual([page.status, await page.text(), page.headers.get("cache-control")], [200, "<h1>the desk</h1>", "no-cache"], "the sign-in page is for everyone");
  assert.match(page.headers.get("content-security-policy")!, /^default-src 'self'; .*frame-ancestors 'none'/);
  const asha = await signedIn(app, "asha");
  const act = (body: unknown) => reply(app.request("/desk/acts", json("POST", body, asha)));
  assert.deepEqual(await act(approve), [409, { error: "acc_1 has no draft waiting for a review" }]);
  assert.deepEqual(await act({ ...approve, reason: "  " }), [400, { error: "reason must be 1 to 500 printable characters, and not only spaces" }]);
  assert.deepEqual(await act({ ...approve, by: "ben" }), [400, { error: "the body has 1 field(s) Tripwire doesn't know" }]);
  assert.deepEqual(await act({ do: "reopen", accountId: "acc_1", reason: "x" }),
    [400, { error: "deviceId must be an ID: 1 to 64 letters, digits, _ . : or -, starting with a letter or digit; the body has 1 field(s) Tripwire doesn't know" }]);
  assert.deepEqual(await act({ ...approve, do: "__proto__" }), [400, { error: "do must be one of approve, reject, retire, reopen" }]);
  assert.equal((await act({ ...approve, reason: "x".repeat(5000) }))[0], 413);
  assert.equal((await app.request("/desk/acts", { method: "POST", headers: { cookie: asha }, body: new URLSearchParams({ do: "approve" }) })).status, 415);
  assert.equal((await app.request("/desk/accounts/a%20b", json("GET", undefined, asha))).status, 400);
  lines.length = 0;
  const failed = await app.request("/desk/accounts/acc_1", json("GET", undefined, asha));
  assert.equal(failed.headers.get("cache-control"), "no-store");
  assert.deepEqual(await reply(failed), [503, { error: "Tripwire couldn't do that just now: try again" }]);
  assert.deepEqual(lines, ["error: GET /desk/accounts/:id failed: the database is gone"]);
});

const { events, labels, accounts } = generate(42);
/** The attacks and look-alikes only: few events, and nearly every case, loss and refusal. */
const planted = events.filter((e) => labels.find((l) => l.eventId === e.id)!.scenario !== "normal");
const flagged = (d: { action: string }) => d.action !== "ALLOW";

/** Every event that a slice says something about is in it, and so is whoever it belongs to: the pages look both up. */
function assertWhole(part: Slice, what: string) {
  const [known, customers] = [new Set(part.events.map((e) => e.id)), new Set(part.accounts.map((a) => a.id))];
  assert.equal(known.size, part.events.length, `${what}: each event once`);
  for (const { eventId } of [...part.findings, ...part.signals, ...part.decisions, ...part.denied]) assert.ok(known.has(eventId), `${what}: ${eventId}`);
  for (const { closedBy } of part.cases!) assert.ok(known.has(closedBy), `${what}: ${closedBy} closed a case`);
  for (const e of part.events) assert.ok(customers.has(e.accountId), `${what}: ${e.accountId}`);
}

test("P5: the desk shows what's on record: every stop and case, an account's locks and log, and what each decision rests on", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const service = await liveEngine(store, { mode: "enforce" });
  for (const a of accounts) await service.account(a);
  const world = worldAround({ ...service, handle: async (e) => (await service.handle(e)).answer }, (id) => labels.find((l) => l.eventId === id)!);
  for (const e of planted) await world.play(e);
  await world.reportLosses(Infinity);
  const journal = await service.journal();
  const ids = (list: { eventId: string }[]) => list.map((x) => x.eventId).sort();

  const home = await service.read((desk) => desk.home());
  assertWhole(home, "home");
  assert.ok(journal.decisions.filter(flagged).length < 100, "few enough to see them all");
  assert.deepEqual(ids(home.decisions.filter(flagged)), ids(journal.decisions.filter(flagged)));
  assert.deepEqual(ids(home.denied), ids(journal.denied));
  const [drafts, reviewed] = [home.cases!.filter((k) => k.status === "draft").length, home.cases!.findIndex((k) => k.status !== "draft")];
  assert.deepEqual([home.cases!.length, drafts], [journal.cases!.length, reviewed], "every case, those waiting for a person first");
  assert.ok(drafts > 0 && drafts < home.cases!.length);

  for (const k of journal.cases!) {
    const part = (await service.read((desk) => desk.account(k.accountId)))!;
    assertWhole(part, k.accountId);
    assert.deepEqual(part.cases![0], k);
    assert.deepEqual(ids(part.denied.filter((d) => d.accountId === k.accountId)), ids(journal.denied.filter((d) => d.accountId === k.accountId)), "every event refused on it");
    assert.deepEqual(k.wouldHaveMatched.slice(0, 5).filter((id) => !part.events.some((e) => e.id === id)), [], "some of the events a reviewer would let its pattern match");
    assert.deepEqual(part.log.map((l) => l.did).at(-1), k.status === "draft" ? undefined : k.status, `${k.accountId}'s first review`);
  }
  const stops = await store.db.query<{ id: string; body: Lock }>("select id, body from locked_devices", []);
  const seenOn = (accountId: string) => new Set(planted.filter(hasClient).filter((e) => e.accountId === accountId).map((e) => e.deviceId));
  let elsewhere = 0;
  for (const id of new Set(planted.map((e) => e.accountId))) {
    const [{ locks }, seen] = [(await service.read((desk) => desk.account(id)))!, seenOn(id)];
    assert.deepEqual(locks.map((l) => l.deviceId).sort(), stops.filter((s) => s.body.accountId === id || seen.has(s.id)).map((s) => s.id).sort(), `${id}'s stopped devices`);
    elsewhere += locks.filter((l) => l.accountId !== id).length;
  }
  assert.ok(elsewhere > 0, "a device stopped on one account shows on the others it was on");
  const stopped = journal.cases!.find((k) => k.reason === "stopped" && k.status === "draft")!;
  const { locks } = (await service.read((desk) => desk.account(stopped.accountId)))!;
  assert.ok(locks.some((l) => l.stopEventId === stopped.closedBy && !l.answered), "the stop that closed it holds its device");

  let matched = 0;
  for (const d of journal.decisions.filter(flagged)) {
    const part = (await service.read((desk) => desk.event(d.eventId)))!;
    assertWhole(part, d.eventId);
    const keys = part.signals.map((s) => `${s.eventId}/${s.ruleId}`);
    assert.deepEqual(d.signalsUsed.filter((key) => !keys.includes(key)), [], `${d.eventId}: every signal behind it`);
    for (const key of d.signalsUsed.filter((s) => s.includes("pattern"))) {
      matched++;
      assert.ok(part.cases!.some((k) => k.accountId === part.matches[key.split("/")[0]!]), `${d.eventId}: the case whose pattern ${key} matched`);
    }
  }
  assert.ok(matched > 0);
  assert.equal((await service.read((desk) => desk.event(journal.denied[0]!.eventId)))!.denied.length, 1, "a refused event has a page too");
  assert.deepEqual([await service.read((desk) => desk.account("acc_none")), await service.read((desk) => desk.event("evt_none"))], [undefined, undefined]);

  await service.act({ do: "approve", accountId: stopped.accountId, by: "asha", at: NOW.toISOString(), reason: "called the customer" });
  const [latest] = await service.read((desk) => desk.log());
  assert.deepEqual({ ...latest, at: typeof latest!.at }, { by: "asha", did: "approved", accountId: stopped.accountId, eventId: stopped.closedBy, reason: "called the customer", at: "string" });
});

test("P5: an event that waits for its code is there, wherever it was asked for, before anything about it is on record", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const service = await liveEngine(store, { mode: "enforce" });
  const [one, two] = accounts;
  for (const a of [one!, two!]) await service.account(a);
  const client = { ip: "203.0.113.7", geo: { country: "IN", city: "Pune" }, deviceId: "dev_new", userAgent: "a new browser" };
  const payout = (id: string, accountId: string, more = {}) => ({ id, ts: `2026-11-03T05:0${id.at(-1)}:00.000Z`, accountId, kind: "transaction", type: "payout", amountMinor: 900_000,
    currency: "INR", payeeId: "payee_9", payeeIsNew: true, status: "approved", ...client, ...more }) as TripwireEvent;
  const waitingOn = async (id: string) => (await service.read((desk) => desk.event(id)))!;
  assert.equal((await service.handle(payout("p1", one!.id))).answer, "STEP_UP", "its decision asks");
  let part = await waitingOn("p1");
  assert.deepEqual([part.waiting, part.events.map((e) => e.id), part.decisions, part.signals.length > 0], [["p1"], ["p1"], [], true]);
  await service.resolve("p1", false);
  assert.equal((await service.handle(payout("p2", one!.id, { deviceId: "dev_other" }))).answer, "STEP_UP", "the lock at the door asks");
  part = await waitingOn("p2");
  assertWhole(part, "p2");
  assert.deepEqual([part.waiting, part.events.map((e) => e.id)], [["p2"], ["p2"]]);
  const account = (await service.read((desk) => desk.account(one!.id)))!;
  assert.deepEqual([account.waiting, account.locks.map((l) => [l.deviceId, l.answered])], [["p2"], [["dev_new", true]]]);
  assert.deepEqual((await service.read((desk) => desk.account(two!.id)))!.events, [], "a customer nothing has happened to");
  assert.deepEqual((await service.read((desk) => desk.home())).waiting, ["p2"]);
  assert.equal((await service.waiting()).codes, 1, "the metrics count it too (P6)");
});

test("P5: a busy account's page has its newest events, and still every device stopped on it", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const service = await liveEngine(store, { mode: "enforce" });
  const [{ id: accountId, home, knownDevices }] = accounts as [AccountProfile];
  await service.account(accounts[0]!);
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 5, minute)).toISOString();
  const client = { ip: "203.0.113.7", geo: home, deviceId: knownDevices[0]!.id, userAgent: knownDevices[0]!.userAgent };
  for (const [id, deviceId] of [["p1", "dev_first"], ["p2", "dev_second"]] as const) {
    const payout = { id, ts: at(0), accountId, kind: "transaction", type: "payout", amountMinor: 900_000, currency: "INR", payeeId: "payee_9", payeeIsNew: true, status: "approved", ...client, deviceId };
    assert.equal((await service.handle(payout as TripwireEvent)).answer, "STEP_UP");
    await service.resolve(id, false);
  }
  for (let i = 1; i <= 101; i++) {
    const login = { ts: at(i), accountId, kind: "login", success: true, method: "password", ...client };
    assert.equal((await service.handle({ ...login, id: `l${i}` } as TripwireEvent)).answer, "ALLOW");
    assert.equal((await service.handle({ ...login, id: `r${i}`, deviceId: "dev_first" } as TripwireEvent)).answer, "REFUSED");
  }
  const page = (await service.read((desk) => desk.account(accountId)))!;
  const shown = new Set(page.events.map((e) => e.id));
  assert.deepEqual(["l101", "l2", "l1", "r101", "r2", "r1", "p2"].map((id) => shown.has(id)), [true, true, false, true, true, false, false]);
  assert.deepEqual(page.locks.map((l) => [l.deviceId, l.stopEventId]), [["dev_second", "p2"], ["dev_first", "p1"]]);
});

test("P5: who may sign in comes from the settings, and a wrong entry is named without what's in it", () => {
  const read = (TRIPWIRE_ANALYSTS?: string) => liveConfig({ TRIPWIRE_API_KEYS: "k".repeat(32), TRIPWIRE_ANALYSTS }).analysts;
  assert.deepEqual([read(), read(" ")], [[], []], "none, and no desk");
  assert.deepEqual(read(TRIPWIRE_ANALYSTS).map((a) => [a.name, a.role]), [["asha", "reviewer"], ["ben", "viewer"]]);
  const hash = hashOf("s3cret");
  for (const [bad, problem] of [[`asha:admin:${hash}`, /every entry in TRIPWIRE_ANALYSTS/], ["asha:reviewer:s3cret", /every entry in TRIPWIRE_ANALYSTS/],
    [`tripwire:reviewer:${hash}`, /every entry in TRIPWIRE_ANALYSTS/], [`Asha:viewer:${hash}`, /every entry in TRIPWIRE_ANALYSTS/],
    [`asha:viewer:${hash},asha:reviewer:${hash}`, /two entries for the same name/]] as const) {
    assert.throws(() => read(bad), (err: Error) => problem.test(err.message) && !err.message.includes("s3cret") && !err.message.includes(hash), bad);
  }
});
