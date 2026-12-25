import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import { isRelevant, type SignalStore } from "../signals/local.js";
import { openStore } from "../store/store.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import { CallerError, type Engine, type EngineParts, openEngine } from "./engine.js";
import { noTrace } from "./trace.js";

const { accounts } = generate(42);
const [acc, other] = [accounts[0]!, accounts[1]!];

/** Every agent's signals, shared in process as Meko would share them. */
function sharedSignals(): SignalStore {
  const all: RiskSignal[] = [];
  const recall: SignalStore["recall"] = async (_agent, e) => all.filter((s) => isRelevant(s, e));
  return { write: async (s) => void all.push(s), recall, forDecision: async (owner, e) => (await recall(owner, e)).filter((s) => s.eventId !== e.id),
    sees: () => true, lookup: async () => [] };
}

/** An engine driven by hand: nothing answers a code until the test does. */
async function withEngine(run: (engine: Engine) => Promise<void>, learning?: EngineParts["learning"]) {
  const store = await openStore();
  try {
    await run(await openEngine({ store, signals: sharedSignals(), trace: noTrace, profile: (id) => accounts.find((a) => a.id === id), uaShare: () => 0.5, learning }));
  } finally {
    await store.close();
  }
}

const at = (min: number) => new Date(Date.UTC(2026, 10, 3, 5, min)).toISOString();
const from = (who: typeof acc, deviceId = who.knownDevices[0]!.id) =>
  ({ accountId: who.id, ip: "49.36.1.1", geo: who.home, deviceId, userAgent: who.knownDevices[0]!.userAgent });
const login = (id: string, min: number, who: ReturnType<typeof from>) => ({ ...who, id, ts: at(min), kind: "login", success: true, method: "password" }) as TripwireEvent;
/** To a new bank account. ₹60,000 is 0.6 on its own, so it gets a code from any device; ₹20,000 is 0.4, so it needs another signal. */
const payout = (id: string, min: number, who: ReturnType<typeof from>, amountMinor = 6_000_000) => ({ ...who, id, ts: at(min), kind: "transaction", type: "payout",
  amountMinor, currency: "INR", payeeId: `bnk_${id}`, payeeIsNew: true, status: "approved" }) as TripwireEvent;

test("a code's answer comes when it comes: other events are handled meanwhile, and only then is the decision's outcome known", () => withEngine(async (engine) => {
  assert.equal(await engine.handle(payout("p1", 0, from(acc, "dev_thief"))), "STEP_UP");
  const { decisions, stepUps } = await engine.journal();
  assert.deepEqual([decisions, stepUps], [[], []]);
  assert.equal(await engine.handle(login("l1", 1, from(other))), "ALLOW");
  assert.equal(await engine.handle(login("l2", 2, from(other, "dev_thief"))), "ALLOW", "nothing is stopped yet");
  assert.equal(await engine.resolve("p1", false), "REFUSED");
  assert.deepEqual((await engine.journal()).decisions.map((d) => [d.eventId, d.action, d.outcome]), [["p1", "STEP_UP", "failed"]]);
  assert.equal(await engine.handle(login("l3", 3, from(other, "dev_thief"))), "REFUSED", "its device is locked on every account");
}));

test("an event waiting for its code hasn't happened, so it can't vouch for its own device", () => withEngine(async (engine) => {
  const newOn = async () => (await engine.journal()).findings.filter((f) => f.ruleId === "device.new-device").map((f) => f.eventId);
  assert.equal(await engine.handle(payout("p1", 0, from(acc, "dev_new"))), "STEP_UP");
  await engine.handle(login("l1", 1, from(acc, "dev_new")));
  assert.equal(await engine.handle(payout("p2", 2, from(acc, "dev_new2"))), "STEP_UP");
  assert.deepEqual(await newOn(), ["p1", "l1", "p2"]);
  assert.equal(await engine.resolve("p2", true), "ALLOW");
  await engine.handle(login("l2", 3, from(acc, "dev_new2")));
  assert.deepEqual(await newOn(), ["p1", "l1", "p2"], "once the code is passed, the device is known");
}));

test("a thief who ignores the code gets another one three days later, when the signals on the first try have expired", () => withEngine(async (engine) => {
  // Regression: an event was stored as done while it waited for its code, so by then its device looked familiar, and the payout was allowed.
  assert.equal(await engine.handle(payout("p1", 0, from(acc, "dev_thief"), 2_000_000)), "STEP_UP");
  assert.equal(await engine.handle(payout("p2", 73 * 60, from(acc, "dev_thief"), 2_000_000)), "STEP_UP");
}));

test("a code asked for at the door comes before the agents see the event, and answers its STEP-UP too", () => withEngine(async (engine) => {
  await engine.handle(payout("p1", 0, from(acc, "dev_thief")));
  await engine.resolve("p1", false); // the account now asks devices it doesn't trust for a code
  const seen = async () => (await engine.journal()).findings.some((f) => f.eventId === "p2");
  assert.equal(await engine.handle(payout("p2", 1, from(acc, "dev_new"))), "STEP_UP");
  assert.equal(await seen(), false);
  assert.equal(await engine.resolve("p2", true), "ALLOW");
  assert.equal(await seen(), true);
  const { decisions, stepUps } = await engine.journal();
  assert.deepEqual(decisions.at(-1), { ...decisions.at(-1), eventId: "p2", action: "STEP_UP", outcome: "passed" });
  assert.deepEqual(stepUps.map((s) => s.id), ["p1-otp", "p2-otp"], "one code per event");
}));

test("each code is answered once, and an answer nobody waits for is an error", () => withEngine(async (engine) => {
  await engine.handle(payout("p1", 0, from(acc, "dev_new")));
  await assert.rejects(engine.resolve("p9", true), new CallerError("no one-time code is waiting for an answer on p9"));
  assert.equal(await engine.resolve("p1", false), "REFUSED");
  assert.equal(await engine.resolve("p1", false), "REFUSED", "the same answer again changes nothing");
  await assert.rejects(engine.resolve("p1", true), CallerError);
  assert.deepEqual((await engine.journal()).decisions.map((d) => d.outcome), ["failed"]);
}));

test("only an event on record can be reported lost, and it counts once", () => withEngine(async (engine) => {
  assert.equal(await engine.handle(payout("p1", 0, from(acc), 2_000_000)), "ALLOW");
  await assert.rejects(engine.lost("p9", at(60)), new CallerError("a loss was reported for p9, which isn't an event on record"));
  await engine.lost("p1", at(60));
  assert.equal(await engine.handle(payout("p2", 90, from(other), 2_000_000)), "STEP_UP", "the loss boosted the rule that saw it (L7)");
  await engine.resolve("p2", true);
  const { boosts } = await engine.journal();
  assert.deepEqual(boosts!.map((b) => [b.lossId, b.undoneBy]), [["p1", "p2"]]);
  await engine.lost("p1", at(120));
  assert.deepEqual((await engine.journal()).boosts, boosts, "reported again, it doesn't bring back a boost an owner's code undid");
}, { file: async () => "sha", approve: async () => ({}) }));

test("P2: what the app does with an event it already asked about, at every stage of it", () => withEngine(async (engine) => {
  assert.equal(await engine.answerTo("p1"), undefined);
  await engine.handle(payout("p1", 0, from(acc, "dev_thief")));
  assert.equal(await engine.answerTo("p1"), "STEP_UP", "still waiting for its code");
  await engine.resolve("p1", false);
  await engine.handle(login("l1", 1, from(other)));
  await engine.handle(login("l2", 2, from(other, "dev_thief")));
  assert.deepEqual([await engine.answerTo("p1"), await engine.answerTo("l1"), await engine.answerTo("l2")], ["REFUSED", "ALLOW", "REFUSED"]);
}));
