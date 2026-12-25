import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { generate } from "../generator/generate.js";
import { makeRng } from "../generator/rng.js";
import { CallerError } from "../runner/engine.js";
import type { Journal } from "../runner/journal.js";
import { browserShares, worldAround } from "../runner/replay.js";
import { openStore } from "../store/store.js";
import type { TripwireEvent } from "../types.js";
import { openAccounts } from "./accounts.js";
import { LateError, liveEngine, openService, type Service } from "./service.js";

const { events, labels, accounts } = generate(42);
/** The attacks and look-alikes only: few events, and nearly every case, loss and refusal. */
const planted = events.filter((e) => labels.find((l) => l.eventId === e.id)!.scenario !== "normal");

/** Where a test keeps a database. It's gone when the test is. */
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tripwire-live-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return join(dir, "db");
}

const ENFORCE = { mode: "enforce" } as const; // what a replay does

type Calls = Pick<Service, "account" | "handle" | "resolve" | "lost" | "journal">;

/** Sends the service its customers and then a stream, with codes and losses answered from its labels as in a replay. */
async function send(service: Calls, stream: TripwireEvent[]) {
  for (const a of accounts) await service.account(a);
  const world = worldAround({ ...service, handle: async (e) => (await service.handle(e)).answer }, (id) => labels.find((l) => l.eventId === id)!);
  for (const e of stream) await world.play(e);
  return world;
}

/** The same to its end, the last losses included, and then everything the service wrote down but how long it took. */
async function play(service: Calls, stream: TripwireEvent[]) {
  await (await send(service, stream)).reportLosses(Infinity);
  const journal: Journal = await service.journal();
  return { ...journal, decisions: journal.decisions.map((d) => ({ ...d, latencyMs: 0 })) };
}

/** What an engine kept open writes for a stream. */
async function unbroken(stream: TripwireEvent[]) {
  const store = await openStore();
  const written = await play(await liveEngine(store, ENFORCE), stream);
  await store.close();
  for (const [what, list] of Object.entries(written)) assert.ok(list.length > 0, `something of everything: ${what}`);
  return written;
}
const expected = await unbroken(planted);

/** The service in a process of its own, killed at a random moment during some of its calls. A call that got no answer is sent again to the next one. */
function killedDuring(calls: number[], seed: number, database: string) {
  const rng = makeRng(seed);
  let running: { child: ChildProcess; exited: Promise<undefined> } | undefined;
  let [sent, starts] = [0, 0];
  async function start() {
    assert.ok(starts++ <= calls.length, "the service stopped without being killed");
    const child = fork(fileURLToPath(new URL("./service.child.ts", import.meta.url)), [database]);
    child.on("error", () => {}); // a message to a process that was just killed
    const exited = once(child, "exit").then(() => undefined);
    await Promise.race([once(child, "message"), exited.then(() => assert.fail("the service didn't start"))]);
    return { child, exited };
  }
  async function sendCall(call: string, args: unknown[]): Promise<{ answer: never } | undefined> {
    const { child, exited } = (running ??= await start());
    const answer = Promise.race([once(child, "message").then(([m]) => m), exited]);
    await new Promise((done) => child.send({ call, args }, done));
    if (calls.includes(sent++)) {
      const moment = performance.now() + rng.next() * 4;
      while (performance.now() < moment); // a timer would be too coarse
      child.kill("SIGKILL");
    }
    return answer;
  }
  async function ask(call: string, ...args: unknown[]) {
    for (;;) {
      const got = await sendCall(call, args);
      if (got) return got.answer;
      running = undefined;
    }
  }
  const service: Calls = { account: (p) => ask("account", p), handle: (e) => ask("handle", e), resolve: (id, passed) => ask("resolve", id, passed), lost: (id, at) => ask("lost", id, at),
    journal: () => ask("journal") };
  const stop = async () => {
    running?.child.kill();
    await running?.exited;
  };
  return { service, starts: () => starts, stop };
}

test("P2: a process killed mid-stream and started again ends in the same decisions, signals, codes and cases as an unbroken one", async (t) => {
  const killed = killedDuring([20, 170, 210, 250], 7, folder(t)); // the first while it's still told its 150 customers
  try {
    assert.deepEqual(await play(killed.service, planted), expected);
    assert.equal(killed.starts(), 5);
  } finally {
    await killed.stop();
  }
});

test("P2: nothing the engine decides on is only in its memory: opened again every third call, it writes the same as one kept open", async () => {
  const store = await openStore();
  let [engine, calls] = [await liveEngine(store, ENFORCE), 0];
  const reopened = async () => (calls++ % 3 === 0 ? (engine = await liveEngine(store, ENFORCE)) : engine);
  const written = await play({ account: async (p) => (await reopened()).account(p), handle: async (e) => (await reopened()).handle(e), resolve: async (id, passed) => (await reopened()).resolve(id, passed),
    lost: async (id, at) => (await reopened()).lost(id, at), journal: async () => (await reopened()).journal() }, events);
  assert.deepEqual(written, await unbroken(events));
  await store.close();
});

test("P2: a call whose database fails partway changes nothing, one saved just before the failure counts once, and the service carries on", async (t) => {
  const rng = makeRng(11);
  let [next, failures] = [60, 0];
  /** Fails a statement now and then, a commit after it's saved. Rarely enough that a call's second try goes through. */
  async function unlessItFails<T>(statement: () => Promise<T>, saves = false): Promise<T> {
    if (--next > 0) return statement();
    [next, failures] = [rng.int(60, 100), failures + 1];
    if (saves) await statement();
    throw new Error("the connection was lost");
  }
  const { query, exec } = PGlite.prototype;
  t.mock.method(PGlite.prototype, "query", function (this: PGlite, ...a: Parameters<typeof query>) { return unlessItFails(() => query.apply(this, a)); });
  t.mock.method(PGlite.prototype, "exec", function (this: PGlite, ...a: Parameters<typeof exec>) { return unlessItFails(() => exec.apply(this, a), a[0] === "commit"); });
  const failing = await openService({ database: folder(t), ...ENFORCE });
  const again = async <T>(call: () => Promise<T>): Promise<T> => call().catch(() => again(call));
  const got = await play({ account: (p) => again(() => failing.account(p)), handle: (e) => again(() => failing.handle(e)), resolve: (id, passed) => again(() => failing.resolve(id, passed)),
    lost: (id, at) => again(() => failing.lost(id, at)), journal: () => again(() => failing.journal()) }, planted);
  await failing.close();
  assert.ok(failures > 10, `${failures} failures`);
  assert.deepEqual(got, expected);
});

test("calls are handled in the order they came, and one that can't be right changes nothing for the others", async (t) => {
  const service = await openService({ database: folder(t), ...ENFORCE });
  const payment = events.find((e) => e.kind === "transaction")!;
  await assert.rejects(service.handle(payment), new CallerError(`${payment.accountId} isn't an account on record: send it first`));
  await service.account(accounts.find((a) => a.id === payment.accountId)!);
  const [first, wrong, repeated] = await Promise.allSettled([service.handle(payment), service.resolve("evt_none", true), service.handle(payment)]);
  assert.deepEqual([first.status, repeated], ["fulfilled", first]);
  assert.ok(wrong.status === "rejected" && wrong.reason instanceof CallerError);
  await service.close();
  await assert.rejects(service.handle(payment), /shutting down/);
});

/** How long a caller waited to hear that there's no answer yet. One who never hears fails the test, rather than hanging it. */
async function lateAfter(call: Promise<unknown>) {
  const from = performance.now();
  await assert.rejects(Promise.race([call, sleep(5_000, undefined, { ref: false })]), LateError);
  return performance.now() - from;
}

test("P4: while the database hangs, every caller hears within the deadline; a call saved late counts once, and one whose turn came too late was dropped", async (t) => {
  const service = await openService({ database: folder(t), ...ENFORCE });
  const [first, second] = events.filter((e) => e.kind === "login" && e.success);
  for (const id of [first!.accountId, second!.accountId]) await service.account(accounts.find((a) => a.id === id)!);
  const [{ query }, hang] = [PGlite.prototype, Promise.withResolvers<void>()];
  const hanging = t.mock.method(PGlite.prototype, "query", function (this: PGlite, ...a: Parameters<typeof query>) { return hang.promise.then(() => query.apply(this, a)); });
  const waits = await Promise.all([service.handle(first!), service.handle(second!), service.resolve("evt_1", true), service.lost("evt_1", first!.ts), service.account(accounts[0]!), service.waiting()].map(lateAfter));
  assert.ok(waits.every((ms) => ms < 1_000), `${waits.map(Math.round)}`);
  hanging.mock.restore();
  hang.resolve();
  const another = (e: TripwireEvent) => ({ ...e, method: "otp" }) as TripwireEvent;
  await assert.rejects(service.handle(another(first!)), new CallerError(`${first!.id} is already on record for another event`), "saved after all");
  assert.equal((await service.handle(first!)).answer, "ALLOW");
  assert.equal((await service.handle(another(second!))).answer, "ALLOW", "its ID was still free");
  await service.close();
});

test("P3: a passed code lets its event through, whatever an attacker did on the account while the owner typed it in", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const service = await liveEngine(store, ENFORCE);
  const [owner, other] = [accounts[0]!, accounts[1]!];
  for (const a of [owner, other]) await service.account(a);
  const from = (deviceId: string, second: number, what: object) => ({ id: `${deviceId}_${second}`, ts: new Date(Date.UTC(2026, 10, 3, 5, 0, second)).toISOString(),
    accountId: owner.id, ip: `49.36.1.${deviceId.length}`, geo: owner.home, deviceId, userAgent: "a browser nobody has", ...what }) as TripwireEvent;
  const payout = { kind: "transaction", type: "payout", amountMinor: 6_000_000, currency: "INR", payeeId: "bnk_9", payeeIsNew: true, status: "approved" };
  assert.equal((await service.handle(from("thief", 0, payout))).answer, "STEP_UP");
  await service.resolve("thief_0", false); // now the account asks for a code at the door
  assert.deepEqual((await service.handle(from("new_phone", 10, payout))).rules, ["lock.unverified-device"]);
  for (let s = 11; s <= 20; s++) await service.handle(from("thief_2", s, { kind: "login", success: false, method: "password", failureReason: "bad_password" }));
  const { signals } = await service.journal();
  assert.ok(signals.some((s) => s.score >= 0.8 && s.accountId === owner.id), "enough to block on its own");
  assert.equal(await service.resolve("new_phone_10", true), "ALLOW");
});

test("P3: the customers it knows are the ones the app last described, and a browser is as rare as it is among their devices", async (t) => {
  const store = await openStore();
  t.after(() => store.close());
  const agents = [...new Set(accounts.flatMap((a) => a.knownDevices.map((d) => d.userAgent))), "a browser nobody has"];
  const shares = (of: { uaShare(ua: string): number }) => agents.map((ua) => of.uaShare(ua));
  const known = await openAccounts(store.db);
  assert.deepEqual(new Set(shares(known)), new Set([1]), "with no customers to compare with, nothing is rare");
  for (const a of accounts) await known.put(a);
  assert.deepEqual(shares(known), shares({ uaShare: browserShares(accounts) }), "as in a replay");
  const [first, ...others] = accounts;
  const moved = { ...first!, knownDevices: [{ id: "dev_new", userAgent: "a browser nobody has" }] };
  await known.put(moved);
  for (const now of [known, await openAccounts(store.db)]) {
    assert.deepEqual(now.profile(moved.id), moved);
    assert.deepEqual(shares(now), shares({ uaShare: browserShares([moved, ...others]) }));
  }
});

/** A Postgres server where these tests may make databases of their own. CI has one. */
const SERVER = process.env.TEST_DATABASE_URL;
async function databaseOn(server: string, t: TestContext) {
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  const [name, url] = [`tripwire_test_${randomUUID().slice(0, 8)}`, new URL(server)];
  await admin.query(`create database ${name}`);
  t.after(async () => {
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  });
  url.pathname = name;
  return { database: url.href, disconnect: () => admin.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1", [name]) };
}

test("P2: on a Postgres server, a stream ends as it does in a folder, a lost connection included, and only one Tripwire uses the database",
  { skip: SERVER ? false : "needs TEST_DATABASE_URL" }, async (t) => {
    const warnings: string[] = [];
    process.on("warning", (w) => warnings.push(w.message));
    const { database, disconnect } = await databaseOn(SERVER!, t);
    const service = await openService({ database, ...ENFORCE });
    await send(service, planted.slice(0, 50));
    await assert.rejects(openService({ database, ...ENFORCE }), /another Tripwire is using this database/);
    await disconnect();
    await assert.rejects(service.journal(), "the call that finds the connection gone fails, and the next one opens a new one");
    assert.deepEqual(await play(service, planted), expected, "what was sent twice counts once");
    await service.close();
    assert.deepEqual(warnings, [], "pg 8 warns about statements that overlap, and pg 9 will refuse them");
  });

/** Passes everything on to a server, until its connections freeze: they stay open, and nothing gets through. */
async function freezable(t: TestContext, to: URL) {
  const open = new Set<Socket>();
  const proxy = createServer((near) => {
    const far = connect(Number(to.port || 5432), to.hostname);
    for (const [from, onto] of [[near, far], [far, near]] as const) {
      open.add(from);
      from.on("error", () => {}).on("close", () => onto.destroy()).pipe(onto);
    }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    proxy.close();
    for (const s of open) s.destroy();
  });
  const through = new URL(to);
  [through.hostname, through.port] = ["127.0.0.1", String((proxy.address() as AddressInfo).port)];
  return { url: through.href, freeze: () => open.forEach((s) => s.unpipe().pause()) };
}

test("P4: when a Postgres server stops answering without hanging up, callers hear within the deadline, and Tripwire connects again by itself",
  { skip: SERVER ? false : "needs TEST_DATABASE_URL" }, async (t) => {
    const { database } = await databaseOn(SERVER!, t);
    const { url, freeze } = await freezable(t, new URL(database));
    const service = await openService({ database: url, ...ENFORCE });
    const [first, second] = events.filter((e) => e.kind === "login" && e.success);
    for (const id of [first!.accountId, second!.accountId]) await service.account(accounts.find((a) => a.id === id)!);
    const answer = await service.handle(first!);
    freeze();
    const from = performance.now();
    const waits: number[] = [];
    /** As an app would: the same event again, until there's an answer. */
    const again = async (): Promise<unknown> => {
      const asked = performance.now();
      return service.handle(second!).catch((err) => {
        assert.ok(!(err instanceof CallerError) && performance.now() - from < 30_000, err);
        waits.push(performance.now() - asked);
        return again();
      });
    };
    await again();
    assert.ok(waits.length > 5 && waits.every((ms) => ms < 1_000), `${waits.map(Math.round)}`);
    assert.deepEqual(await service.handle(first!), answer, "it remembers what it knew before");
    await service.close();
  });
