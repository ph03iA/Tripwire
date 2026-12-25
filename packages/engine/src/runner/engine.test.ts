import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import { isRelevant, type SignalStore } from "../signals/local.js";
import { openStore } from "../store/store.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import { CallerError, type Engine, type EngineParts, openEngine } from "./engine.js";
import type { Mode } from "./modes.js";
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

/** Engines driven by hand, all on one database: nothing answers a code until the test does. */
async function withEngines(run: (open: (mode: Mode) => Promise<Engine>) => Promise<void>, learning?: EngineParts["learning"]) {
  const store = await openStore();
  const signals = sharedSignals();
  try {
    await run((mode) => openEngine({ mode, store, signals, trace: noTrace, profile: (id) => accounts.find((a) => a.id === id), uaShare: () => 0.5, learning }));
  } finally {
    await store.close();
  }
}
const withEngine = (run: (engine: Engine) => Promise<void>, learning?: EngineParts["learning"]) => withEngines(async (open) => run(await open("enforce")), learning);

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
  const charge = { ...payout("c1", 2, from(acc, "dev_new"), 50_000), type: "card_charge" } as TripwireEvent;
  assert.equal(await engine.handle(charge), "ALLOW", "the owner's new phone needs one code, and is trusted from then on");
  assert.equal(await engine.handle({ ...charge, id: "c2", deviceId: "dev_newer" } as TripwireEvent), "STEP_UP");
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
  const why = { action: "STEP_UP", risk: 0.76, rules: ["txn.payout-new-bank", "device.new-device", "policy.step-up"] };
  const reasoning = (await engine.answerTo(p1))!.reasoning!;
  assert.match(reasoning, /0\.76/);
  assert.deepEqual(await engine.answerTo(p1), { answer: "STEP_UP", ...why, reasoning }, "still waiting for its code");
  await engine.resolve("p1", false);
  await engine.handle(l1);
  await engine.handle(l2);
  await engine.handle(p2);
  assert.deepEqual(await engine.answerTo(p1), { answer: "REFUSED", ...why, reasoning });
  assert.deepEqual(await engine.answerTo(l1), { answer: "ALLOW", action: "ALLOW", rules: [] });
  assert.deepEqual(await engine.answerTo(l2), { answer: "REFUSED", action: "BLOCK", rules: ["lock.device"], reasoning: "this device was stopped at p1" });
  assert.deepEqual(await engine.answerTo(p2), { answer: "STEP_UP", action: "STEP_UP", rules: ["lock.unverified-device"],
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

const LEARNING = { file: async () => "sha", approve: async () => ({}) };
/** A device two other customers used today: its payout on a third account is a BLOCK. */
async function sharedByThree(engine: Engine, id: string) {
  await engine.handle(login(`${id}_a`, 0, from(other, "dev_thief")));
  await engine.handle(login(`${id}_b`, 1, from(third, "dev_thief")));
  const event = payout(id, 2, from(acc, "dev_thief"));
  return { event, answer: await engine.handle(event) };
}
const failedLogin = (id: string, min: number, who: ReturnType<typeof from>) => ({ ...login(id, min, who), success: false, failureReason: "bad_password" }) as TripwireEvent;

test("P5: a customer who failed their code gets one more from a reviewer, and passing it clears them", () => withEngine(async (engine) => {
  const reopen = () => engine.act({ do: "reopen", deviceId: "dev_new", by: "asha", at: at(20), reason: "called the customer" });
  const caseOf = async () => (await engine.journal()).cases!.find((k) => k.accountId === acc.id)!;
  await assert.rejects(reopen(), CallerError, "it isn't stopped");
  assert.equal(await engine.handle(payout("p1", 0, from(acc, "dev_new"))), "STEP_UP");
  assert.equal(await engine.resolve("p1", false), "REFUSED");
  assert.equal(await engine.handle(login("l1", 1, from(acc, "dev_new"))), "REFUSED");
  await reopen();
  await assert.rejects(reopen(), CallerError, "it gets a code already");
  assert.equal(await engine.handle(login("l2", 21, from(other, "dev_new"))), "REFUSED", "only on the account it was stopped on, where the code goes to its owner");
  assert.equal(await engine.handle(payout("p2", 22, from(acc, "dev_new"))), "STEP_UP");
  assert.equal(await engine.resolve("p2", true), "ALLOW", "one code, and the payment goes through");
  assert.deepEqual([(await caseOf()).standing, (await engine.journal()).decisions[0]!.recovery], ["retired", { eventId: "p2", passed: true }]);
  assert.equal(await engine.handle(login("l3", 23, from(other, "dev_new"))), "ALLOW");
}, LEARNING));

test("P5: an attacker who talks a reviewer into another code still needs the customer's phone", () => withEngine(async (engine) => {
  const reopen = () => engine.act({ do: "reopen", deviceId: "dev_thief", by: "asha", at: at(20), reason: "the caller said it was them" });
  assert.equal((await sharedByThree(engine, "p1")).answer, "BLOCK");
  await assert.rejects(reopen(), CallerError, "after a BLOCK it gets a code anyway");
  assert.equal(await engine.handle(login("l1", 3, from(acc, "dev_thief"))), "STEP_UP");
  assert.equal(await engine.resolve("l1", false), "REFUSED");
  await reopen();
  assert.equal(await engine.handle(login("l2", 21, from(acc, "dev_thief"))), "STEP_UP");
  assert.equal(await engine.resolve("l2", false), "REFUSED");
  assert.equal(await engine.handle(login("l3", 22, from(acc, "dev_thief"))), "REFUSED");
  assert.deepEqual((await engine.journal()).cases!.map((k) => [k.status, k.standing]), [["approved", "probation"]]);
}, LEARNING));

test("P5: a person can only do what's left to do, and an error changes nothing", () => withEngine(async (engine) => {
  const asha = { by: "asha", at: at(20), reason: "called the customer" };
  for (const what of ["approve", "reject", "retire"] as const) await assert.rejects(engine.act({ do: what, accountId: acc.id, ...asha }), CallerError);
  await sharedByThree(engine, "p1");
  await assert.rejects(engine.act({ do: "retire", accountId: acc.id, ...asha }), CallerError);
  await engine.act({ do: "approve", accountId: acc.id, ...asha });
  await assert.rejects(engine.act({ do: "reject", accountId: acc.id, ...asha }), CallerError);
  await engine.act({ do: "retire", accountId: acc.id, ...asha });
  assert.deepEqual((await engine.journal()).cases!.map((k) => [k.status, k.standing, k.review!.by]), [["approved", "retired", "asha"]]);
}, LEARNING));

test("P4: shadow mode stops nobody and asks for nothing, and the record says what Tripwire would have done", () => withEngines(async (open) => {
  const engine = await open("shadow");
  const { event, answer } = await sharedByThree(engine, "p1");
  assert.equal(answer, "ALLOW");
  const { reasoning, ...reply } = (await engine.answerTo(event))!;
  assert.deepEqual(reply, { answer: "ALLOW", action: "BLOCK", risk: 0.928, rules: ["device.shared", "txn.payout-new-bank", "device.new-device", "policy.block"] });
  assert.match(reasoning!, /^BLOCK: risk 0.93/);
  await assert.rejects(engine.resolve("p1", false), CallerError, "no code was asked for");
  assert.equal(await engine.handle(login("l1", 3, from(acc, "dev_thief"))), "ALLOW", "nor is its device locked");
  const written = await engine.journal();
  assert.deepEqual(written.decisions.map((d) => [d.eventId, d.action, d.outcome]), [["p1", "BLOCK", "watched"], ["l1", "BLOCK", "watched"]]);
  assert.deepEqual([written.denied, written.stepUps, written.cases], [[], [], []]);
  assert.equal(written.findings.some((f) => f.eventId === "l1" && f.ruleId === "device.new-device"), false, "the payout went through, so its device has been used");
  await engine.lost("p1", at(60));
  const { cases, boosts } = await engine.journal();
  assert.deepEqual(cases!.map((c) => [c.closedBy, c.reason, c.status, c.standing]), [["p1", "money lost", "approved", "probation"]], "it still learns from what customers report");
  assert.deepEqual(boosts, [], "but boosts nothing, since no code would ever undo it");
}, LEARNING));

test("P4: step-up mode asks for a code wherever Tripwire would block or refuse, and only a failed code stops anything", () => withEngines(async (open) => {
  const engine = await open("step-up");
  const { event, answer } = await sharedByThree(engine, "p1");
  assert.equal(answer, "STEP_UP");
  assert.deepEqual([(await engine.answerTo(event))!.action, (await engine.journal()).decisions], ["BLOCK", []]);
  assert.equal(await engine.resolve("p1", false), "REFUSED");
  assert.equal(await engine.handle(login("l1", 3, from(other, "dev_thief"))), "STEP_UP", "enforce mode would refuse its device from now on");
  assert.deepEqual((await engine.journal()).cases!.map((c) => c.closedBy), ["p1"]);
  assert.equal(await engine.resolve("l1", false), "REFUSED");
  assert.equal(await engine.handle(failedLogin("l2", 4, from(other, "dev_thief"))), "ALLOW", "a failed login isn't asked for a code");
  assert.equal(await engine.handle(login("l3", 5, from(third, "dev_thief"))), "STEP_UP");
  assert.equal(await engine.resolve("l3", true), "ALLOW");
  const next = login("l4", 6, from(third, "dev_thief"));
  await engine.handle(next);
  assert.ok(!(await engine.answerTo(next))!.rules.includes("lock.device"), "a passed code unlocks its device, and the agents judge it again");
  const { decisions, denied, cases } = await engine.journal();
  assert.deepEqual(decisions.slice(0, 1).map((d) => [d.eventId, d.action, d.outcome]), [["p1", "BLOCK", "failed"]]);
  assert.deepEqual(denied.map((d) => [d.eventId, d.rule]), [["l1", "lock.device"]]);
  assert.deepEqual(cases!.map((c) => c.closedBy), ["p1", "l1"], "a code failed at the door is a stop too");
}, LEARNING));

test("P4: no mode asks for a code on a failed login: that would let anyone's guesses text the owner", async () => {
  for (const mode of ["shadow", "step-up", "enforce"] as const) {
    await withEngines(async (open) => {
      const engine = await open(mode);
      const later = 4 * 24 * 60; // the device still counts as shared, but the signals on it have expired
      await engine.handle(login("a", 0, from(other, "dev_shared")));
      await engine.handle(login("b", 1, from(third, "dev_shared")));
      assert.equal(await engine.handle(failedLogin("f", later, from(acc, "dev_shared"))), "ALLOW", mode);
      assert.deepEqual((await engine.journal()).decisions.map((d) => [d.eventId, d.action, d.outcome]), [["f", "STEP_UP", "watched"]], mode);
      for (let i = 0; i < 10; i++) await engine.handle(failedLogin(`g${i}`, later + 1, from(acc, "dev_guess")));
      const last = (await engine.journal()).decisions.at(-1)!;
      assert.deepEqual([last.action, last.outcome], ["BLOCK", mode === "enforce" ? "blocked" : "watched"], `${mode}: a burst of guesses still locks its device when it may`);
    });
  }
});

test("P4: a lock is kept while the mode is softer, and counts again when it isn't", () => withEngines(async (open) => {
  const enforcing = await open("enforce");
  await enforcing.handle(payout("p1", 0, from(acc, "dev_thief")));
  await enforcing.resolve("p1", false);
  assert.equal(await (await open("shadow")).handle(login("l1", 1, from(other, "dev_thief"))), "ALLOW");
  assert.equal(await (await open("step-up")).handle(login("l2", 2, from(other, "dev_thief"))), "STEP_UP");
  assert.equal(await (await open("enforce")).handle(login("l3", 3, from(other, "dev_thief"))), "REFUSED");
}));
