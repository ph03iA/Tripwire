import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { liveConfig } from "../config.js";
import { generate } from "../generator/generate.js";
import { dryMeko } from "../meko/dry.js";
import type { Mcp } from "../meko/mcp.js";
import { openJournal } from "../runner/journal.js";
import { worldAround } from "../runner/replay.js";
import { oneAtATime } from "../store/db.js";
import { openStore } from "../store/store.js";
import type { RiskSignal } from "../types.js";
import { liveEngine } from "./service.js";
import { anonymous, openOutbox, type Outbox, shareSignals, type Sharing } from "./share.js";

const ID_KEY = "k".repeat(32);
const START = new Date("2026-11-01T00:00:00Z"); // before every event here, so that none is too old to send
const { events, labels, accounts } = generate(42);
const planted = events.filter((e) => labels.find((l) => l.eventId === e.id)!.scenario !== "normal");

const keyed = (signals: RiskSignal[], key = ID_KEY) => signals.map((s) => anonymous(s, key)).map((s) => `${s.eventId}/${s.ruleId}`);
const keysIn = (meko: ReturnType<typeof dryMeko>) => [...meko.memories.values()].map((m) => (m.metadata as { key: string }).key);

/** Sends to a stand-in for Meko, without the real waits. */
const sharing = (outbox: Outbox, mcp: Mcp, over: Partial<Sharing> = {}) =>
  shareSignals({ outbox, idKey: ID_KEY, log: { info() {}, error() {} }, now: () => START, wait: () => sleep(1), connect: async () => ({ datapackId: "pack-live", mcp }), ...over });

async function emptied(outbox: Outbox) {
  for (const until = performance.now() + 20_000; await outbox.unshared(START); await sleep(2)) assert.ok(performance.now() < until, "signals are still waiting");
}

const signal = (n: number, ts = "2026-11-05T10:00:00.000Z"): RiskSignal => ({ agent: "device", ruleId: "device.new-device", type: "new_device", score: 0.4, accountId: "acc_1",
  eventId: `evt_${n}`, eventKind: "login", ts, entities: { deviceId: "dev_9", ip: "203.0.113.7" }, evidence: "first time dev_9 is used on the account" });

/** A database holding these signals and nothing else. */
async function holding(signals: RiskSignal[]) {
  const store = await openStore();
  await openJournal(store.db).signals(signals);
  return { outbox: openOutbox(store.db), close: store.close };
}

test("P4: Meko cut off again and again mid-stream misses no signal, changes no decision, and never learns who a signal is about", async () => {
  const play = async (during: (outbox: Outbox) => Promise<unknown>) => {
    const store = await openStore();
    const [engine, inTurn] = [await liveEngine(store, { mode: "enforce" }), oneAtATime()];
    for (const a of accounts) await engine.account(a);
    const over = during({ unshared: (at) => inTurn(() => engine.unshared(at)), shared: (n) => inTurn(() => engine.shared(n)) });
    const world = worldAround({ handle: (e) => inTurn(async () => (await engine.handle(e)).answer), resolve: (id, passed) => inTurn(() => engine.resolve(id, passed)),
      lost: (id, at) => inTurn(() => engine.lost(id, at)) }, (id) => labels.find((l) => l.eventId === id)!);
    for (const e of planted) await world.play(e);
    const journal = await engine.journal();
    await over;
    await store.close();
    return { ...journal, decisions: journal.decisions.map((d) => ({ ...d, latencyMs: 0 })) };
  };

  const meko = dryMeko();
  const sent: string[] = [];
  let [calls, lostAnswers] = [0, 0];
  const failing: Mcp["call"] = async (tool, args, op) => {
    sent.push(JSON.stringify(args));
    const [cutBefore, cutAfter] = [++calls % 3 === 0, calls % 7 === 0];
    if (cutBefore) throw new TypeError("fetch failed");
    const answer = await meko.call(tool, args, op);
    if (cutAfter && tool === "memory_add") lostAnswers++;
    if (cutAfter) throw new Error("the connection closed before the answer");
    return answer;
  };
  let connects = 0;
  const connect: Sharing["connect"] = async () => {
    if (++connects % 4 === 0) throw new TypeError("no connection");
    return { datapackId: "pack-live", mcp: { ...meko, call: failing } };
  };
  const journal = await play(async (outbox) => {
    const { stop } = sharing(outbox, meko, { connect });
    await sleep(200); // the stream is on its way
    await emptied(outbox);
    await stop();
  });
  assert.deepEqual(journal, await play(async () => {}), "the same decisions as without Meko");

  const got = keysIn(meko);
  assert.deepEqual([...new Set(got)], keyed(journal.signals), "every signal, in order");
  assert.ok(lostAnswers > 2 && connects > 20, `it was cut off often enough to tell: ${lostAnswers} ${connects}`);
  assert.equal(got.length, journal.signals.length + lostAnswers, "twice only where the answer was lost");

  const everything = sent.join("\n");
  for (const s of journal.signals) {
    for (const raw of [s.accountId, s.eventId, ...Object.values(s.entities), s.evidence]) assert.ok(!everything.includes(raw), raw);
  }
});

test("P4: a hashed ID still links what's the same, tells nobody what it was, and means nothing under another key", () => {
  const [a, b] = [signal(1), { ...signal(2), accountId: "acc_2" }].map((s) => anonymous(s, ID_KEY));
  assert.deepEqual(a!.entities, b!.entities);
  assert.notEqual(a!.accountId, b!.accountId);
  assert.match(a!.entities.deviceId!, /^dev_[0-9a-f]{16}$/);
  const { deviceId, payeeId } = anonymous({ ...signal(1), entities: { deviceId: "x", payeeId: "x" } }, ID_KEY).entities;
  assert.notEqual(deviceId!.slice(4), payeeId!.slice(4), "a device and a payee with one name aren't one thing");
  assert.notEqual(anonymous(signal(1), "z".repeat(32)).accountId, a!.accountId);
});

test("P4: a restart carries on with the first signal Meko hasn't confirmed", async () => {
  const signals = Array.from({ length: 30 }, (_, n) => signal(n));
  const [meko, { outbox, close }] = [dryMeko(), await holding(signals)];
  for (let starts = 0; await outbox.unshared(START); starts++) {
    assert.ok(starts < 20, "it doesn't get on");
    const { stop } = sharing(outbox, meko);
    for (const had = meko.memories.size; meko.memories.size < Math.min(had + 4, 30); await sleep(1));
    await stop();
  }
  assert.deepEqual([...new Set(keysIn(meko))], keyed(signals));
  await close();
});

test("P4: while Meko takes a call and never answers, events are answered as ever, and a shutdown doesn't wait for it", async () => {
  const store = await openStore();
  const engine = await liveEngine(store, { mode: "enforce" });
  for (const a of accounts) await engine.account(a);
  await openJournal(store.db).signals([signal(1)]);
  const { promise: hungUp, reject } = Promise.withResolvers<never>();
  hungUp.catch(() => {});
  const { promise: asked, resolve: isAsked } = Promise.withResolvers<void>();
  const hanging: Mcp = { ...dryMeko(), call: () => (isAsked(), hungUp), close: async () => reject(new Error("Connection closed")) };
  const { stop } = sharing(engine, hanging);
  await asked;
  const from = performance.now();
  for (const e of events.slice(0, 20)) await engine.handle(e);
  const each = (performance.now() - from) / 20;
  assert.ok(each < 100, `${each} ms`);
  const stopping = performance.now();
  await stop();
  assert.ok(performance.now() - stopping < 100);
  const next = (await engine.unshared(START))!;
  assert.equal(next.signal!.eventId, "evt_1", "it goes out after the next start");
  const { unsent } = await engine.waiting();
  await engine.shared(next.n);
  assert.equal((await engine.waiting()).unsent, unsent - 1, "what the metrics call unsent is what Meko hasn't confirmed (P6)");
  await store.close();
});

test("P4: signals too old to count in any decision aren't sent, and passing over a long backlog of them never reads far ahead", async () => {
  const [old, justInTime] = ["2026-11-05T09:59:59Z", "2026-11-05T10:00:00Z"];
  const signals = Array.from({ length: 2_500 }, (_, n) => signal(n, n === 5 || n === 2_400 ? justInTime : old));
  const [meko, { outbox, close }] = [dryMeko(), await holding(signals)];
  const now = () => new Date("2026-11-08T10:00:00Z");
  const steps: number[] = [];
  const { stop } = sharing({ ...outbox, shared: (n) => (steps.push(n), outbox.shared(n)) }, meko, { now });
  while (await outbox.unshared(now())) await sleep(2);
  await stop();
  assert.deepEqual(keysIn(meko), keyed([signals[5]!, signals[2_400]!]));
  assert.deepEqual(steps, [6, 1_006, 2_006, 2_401, 2_500]);
  await close();
});

test("P4: it waits longer after each failure, up to a minute, and says once that Meko is gone and once that it's back", async () => {
  const [meko, { outbox, close }] = [dryMeko(), await holding([signal(1), signal(2)])];
  const [waits, lines]: [number[], string[]] = [[], []];
  const connect: Sharing["connect"] = async () => {
    if (waits.length < 8) throw new Error("no connection");
    return { datapackId: "pack-live", mcp: meko };
  };
  const { stop } = sharing(outbox, meko, { connect, log: { info: (msg) => void lines.push(`info: ${msg}`), error: (msg) => void lines.push(`error: ${msg}`) }, wait: async (ms) => (waits.push(ms), sleep(1)) });
  await emptied(outbox);
  await stop();
  assert.deepEqual(waits.slice(0, 8), [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  assert.deepEqual(lines, ["error: sharing signals with Meko failed, and is tried again until it works: no connection", "info: signals reach Meko again"]);
  await close();
});

test("P4: nothing goes to Meko unless it's turned on, with a key for the IDs", () => {
  const env = { TRIPWIRE_API_KEYS: "a".repeat(32), MEKO_API_KEY: "mko_tkn_test_123" };
  for (const off of [{}, { TRIPWIRE_MEKO: "" }, { TRIPWIRE_MEKO: "off", TRIPWIRE_ID_KEY: ID_KEY }]) assert.equal(liveConfig({ ...env, ...off }).meko, undefined);
  const { idKey, apiKey } = liveConfig({ ...env, TRIPWIRE_MEKO: "on", TRIPWIRE_ID_KEY: ID_KEY }).meko!;
  assert.deepEqual([idKey, apiKey], [ID_KEY, env.MEKO_API_KEY]);
  for (const [bad, problem] of [[{ TRIPWIRE_MEKO: "yes" }, /TRIPWIRE_MEKO must be on or off/], [{ TRIPWIRE_MEKO: "on" }, /TRIPWIRE_ID_KEY needs/],
    [{ TRIPWIRE_MEKO: "on", TRIPWIRE_ID_KEY: "s3cret" }, /TRIPWIRE_ID_KEY needs/], [{ TRIPWIRE_MEKO: "on", TRIPWIRE_ID_KEY: ID_KEY, MEKO_API_KEY: "" }, /MEKO_API_KEY is missing/]] as const) {
    assert.throws(() => liveConfig({ ...env, ...bad }), (err: Error) => problem.test(err.message) && !err.message.includes("s3cret"));
  }
});
