import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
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
import { engineOn, openService, type Service } from "./service.js";

const { events, labels, accounts } = generate(42);
const known = { profile: (id: string) => accounts.find((a) => a.id === id), uaShare: browserShares(accounts) };
/** The attacks and look-alikes only: few events, and nearly every case, loss and refusal. */
const planted = events.filter((e) => labels.find((l) => l.eventId === e.id)!.scenario !== "normal");

/** Where a test keeps a database. It's gone when the test is. */
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tripwire-live-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return join(dir, "db");
}

type Calls = Pick<Service, "handle" | "resolve" | "lost" | "journal">;

/** Sends a stream to the service, with codes and losses answered from its labels as in a replay. */
async function send(service: Calls, stream: TripwireEvent[]) {
  const world = worldAround(service, (id) => labels.find((l) => l.eventId === id)!);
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
  const written = await play(await engineOn(store, known), stream);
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
    const child = fork(fileURLToPath(new URL("./service.child.ts", import.meta.url)), ["42", database]);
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
  const service: Calls = { handle: (e) => ask("handle", e), resolve: (id, passed) => ask("resolve", id, passed), lost: (id, at) => ask("lost", id, at),
    journal: () => ask("journal") };
  const stop = async () => {
    running?.child.kill();
    await running?.exited;
  };
  return { service, starts: () => starts, stop };
}

test("P2: a process killed mid-stream and started again ends in the same decisions, signals, codes and cases as an unbroken one", async (t) => {
  const killed = killedDuring([20, 60, 100], 7, folder(t));
  try {
    assert.deepEqual(await play(killed.service, planted), expected);
    assert.equal(killed.starts(), 4);
  } finally {
    await killed.stop();
  }
});

test("P2: nothing the engine decides on is only in its memory: opened again every third call, it writes the same as one kept open", async () => {
  const store = await openStore();
  let [engine, calls] = [await engineOn(store, known), 0];
  const reopened = async () => (calls++ % 3 === 0 ? (engine = await engineOn(store, known)) : engine);
  const written = await play({ handle: async (e) => (await reopened()).handle(e), resolve: async (id, passed) => (await reopened()).resolve(id, passed),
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
  const failing = await openService({ database: folder(t), ...known });
  const again = async <T>(call: () => Promise<T>): Promise<T> => call().catch(() => again(call));
  const got = await play({ handle: (e) => again(() => failing.handle(e)), resolve: (id, passed) => again(() => failing.resolve(id, passed)),
    lost: (id, at) => again(() => failing.lost(id, at)), journal: () => again(() => failing.journal()) }, planted);
  await failing.close();
  assert.ok(failures > 10, `${failures} failures`);
  assert.deepEqual(got, expected);
});

test("calls are handled in the order they came, and one that can't be right changes nothing for the others", async (t) => {
  const service = await openService({ database: folder(t), ...known });
  const payment = events.find((e) => e.kind === "transaction")!;
  const [first, wrong, repeated] = await Promise.allSettled([service.handle(payment), service.resolve("evt_none", true), service.handle(payment)]);
  assert.deepEqual([first.status, repeated], ["fulfilled", first]);
  assert.ok(wrong.status === "rejected" && wrong.reason instanceof CallerError);
  await service.close();
  await assert.rejects(service.handle(payment), /shutting down/);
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
    const service = await openService({ database, ...known });
    await send(service, planted.slice(0, 50));
    await assert.rejects(openService({ database, ...known }), /another Tripwire is using this database/);
    await disconnect();
    await assert.rejects(service.journal(), "the call that finds the connection gone fails, and the next one opens a new one");
    assert.deepEqual(await play(service, planted), expected, "what was sent twice counts once");
    await service.close();
    assert.deepEqual(warnings, [], "pg 8 warns about statements that overlap, and pg 9 will refuse them");
  });
