import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import { isRelevant, type SignalStore } from "../signals/local.js";
import { openStore } from "../store/store.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import { CallerError, type Engine, type EngineParts, openEngine } from "./engine.js";
import { noTrace } from "./trace.js";

const { accounts } = generate(42);
const [acc, other, third] = [accounts[0]!, accounts[1]!, accounts[2]!];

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

test("only a payment that went through can be reported lost, and it counts once", () => withEngine(async (engine) => {
  assert.equal(await engine.handle(payout("p1", 0, from(acc), 2_000_000)), "ALLOW");
  await engine.handle(login("l1", 1, from(acc)));
  await engine.handle({ ...payout("p3", 2, from(acc), 2_000_000), status: "declined" } as TripwireEvent);
  assert.equal(await engine.handle({ ...payout("p4", 3, from(third)), ip: "49.36.9.9" } as TripwireEvent), "STEP_UP");
  for (const id of ["p9", "l1", "p3", "p4"]) {
    await assert.rejects(engine.lost(id, at(60)), new CallerError(`a loss was reported for ${id}, which isn't a payment that went through`));
  }
  assert.deepEqual((await engine.journal()).cases, []);
  await engine.lost("p1", at(60));
  assert.equal(await engine.handle(payout("p2", 90, from(other), 2_000_000)), "STEP_UP", "the loss boosted the rule that saw it (L7)");
  await engine.resolve("p2", true);
  const { boosts } = await engine.journal();
  assert.deepEqual(boosts!.map((b) => [b.lossId, b.undoneBy]), [["p1", "p2"]]);
  await engine.lost("p1", at(120));
  assert.deepEqual((await engine.journal()).boosts, boosts, "reported again, it doesn't bring back a boost an owner's code undid");
}, { file: async () => "sha", approve: async () => ({}) }));

test("P2: what the app does with an event it already asked about, at every stage of it, and why", () => withEngine(async (engine) => {
  const [p1, l1, l2, p2] = [payout("p1", 0, from(acc, "dev_thief")), login("l1", 1, from(other)), login("l2", 2, from(other, "dev_thief")), payout("p2", 3, from(acc, "dev_new"))];
  assert.equal(await engine.answerTo(p1), undefined);
  await engine.handle(p1);
  const why = { risk: 0.76, rules: ["txn.payout-new-bank", "device.new-device", "policy.step-up"] };
  const reasoning = (await engine.answerTo(p1))!.reasoning!;
  assert.match(reasoning, /0\.76/);
  assert.deepEqual(await engine.answerTo(p1), { answer: "STEP_UP", ...why, reasoning }, "still waiting for its code");
  await engine.resolve("p1", false);
  await engine.handle(l1);
  await engine.handle(l2);
  await engine.handle(p2);
  assert.deepEqual(await engine.answerTo(p1), { answer: "REFUSED", ...why, reasoning });
  assert.deepEqual(await engine.answerTo(l1), { answer: "ALLOW", rules: [] });
  assert.deepEqual(await engine.answerTo(l2), { answer: "REFUSED", rules: ["lock.device"], reasoning: "this device was stopped at p1" });
  assert.deepEqual(await engine.answerTo(p2), { answer: "STEP_UP", rules: ["lock.unverified-device"],
    reasoning: "this account had a stop, and this device hasn't passed a code on it since: the stop was at p1" });
}));

test("P3: an event's ID stands for that event alone, whatever became of it: another one can't borrow its answer", () => withEngine(async (engine) => {
  const [allowed, waiting, denied] = [payout("p1", 0, from(acc), 100_000), payout("p2", 1, from(acc, "dev_thief")), login("l1", 3, from(other, "dev_thief"))];
  assert.deepEqual([await engine.handle(allowed), await engine.handle(waiting)], ["ALLOW", "STEP_UP"]);
  const refuses = (e: TripwireEvent) => assert.rejects(engine.answerTo(e), new CallerError(`${e.id} is already on record for another event`));
  await refuses({ ...allowed, amountMinor: 9_000_000 } as TripwireEvent);
  await refuses({ ...waiting, accountId: other.id });
  await engine.resolve("p2", false);
  await refuses({ ...waiting, accountId: other.id });
  assert.equal(await engine.handle(denied), "REFUSED");
  await refuses({ ...denied, deviceId: other.knownDevices[0]!.id } as TripwireEvent);
  assert.equal((await engine.answerTo({ ...denied, ts: at(4) }))!.answer, "REFUSED", "sent again, it may have been stamped again");
}));

test("P3: a code nobody answers leaves its event refused, and says nothing about anyone", () => withEngine(async (engine) => {
  const [p1, p2, p3] = [payout("p1", 0, from(acc, "dev_new")), payout("p2", 10, from(other, "dev_thief")), payout("p3", 12, from(other, "dev_new"))];
  await engine.handle(p1);
  await engine.expire(30);
  assert.equal((await engine.answerTo(p1))!.answer, "STEP_UP", "it was asked for just now");
  await engine.expire(0);
  assert.equal((await engine.answerTo(p1))!.answer, "REFUSED");
  await assert.rejects(engine.resolve("p1", true), new CallerError("no one-time code is waiting for an answer on p1"));
  assert.equal(await engine.handle(login("l1", 1, from(acc, "dev_new"))), "ALLOW", "its device isn't locked");
  await engine.handle(p2);
  await engine.resolve("p2", false); // now the other account asks for codes at the door
  assert.equal(await engine.handle(p3), "STEP_UP");
  await engine.expire(0);
  assert.deepEqual([(await engine.answerTo(p3))!.answer, await engine.handle(login("l2", 13, from(acc, "dev_new")))], ["REFUSED", "ALLOW"]);
  const { decisions, denied, stepUps, cases } = await engine.journal();
  assert.deepEqual(decisions.map((d) => [d.eventId, d.outcome]), [["p1", "unanswered"], ["p2", "failed"]]);
  assert.deepEqual([denied.map((d) => d.eventId), stepUps.map((s) => s.id), cases!.map((c) => c.closedBy)], [["p3"], ["p2-otp"], ["p2"]]);
}, { file: async () => "sha", approve: async () => ({}) }));
