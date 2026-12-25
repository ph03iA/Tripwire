import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccountProfile, RiskSignal, SignalType, TripwireEvent } from "../types.js";
import { boostsBehind, capAction, decide, isSensitive, policyRule, triggerOf } from "./decision.js";

const client = { ip: "49.36.0.1", geo: { country: "IN", city: "Mumbai" }, deviceId: "dev_new", userAgent: "ua" };
const at = { id: "e1", ts: "2026-11-03T10:00:00.000Z", accountId: "acc_1" };
const event = (body: object) => ({ ...at, ...client, ...body }) as TripwireEvent;
const login = event({ kind: "login", success: true, method: "password" });
const atHome = event({ kind: "login", success: true, method: "password", deviceId: "dev_home" });
const charge = (rupees: number) => event({ kind: "transaction", type: "card_charge", amountMinor: rupees * 100, currency: "INR", status: "approved" });
const profile: AccountProfile = { id: "acc_1", registeredPhone: "+91", home: client.geo, knownDevices: [{ id: "dev_home", userAgent: "ua" }], knownPayees: [], bankPayee: "bnk" };

let n = 0;
const sig = (type: SignalType, score: number, extra: Partial<RiskSignal> = {}): RiskSignal => ({ agent: "device", ruleId: `rule.${type}`, type, score,
  accountId: "acc_1", eventId: `e${++n}`, eventKind: "login", ts: "2026-11-03T09:00:00.000Z", entities: {}, evidence: `${type} seen`, ...extra });

test("C1: sensitive events and strong signals get a decision; everything else is allowed without review", () => {
  assert.ok(isSensitive(event({ kind: "account_change", field: "password", channel: "app" })), "a password change is a credential change");
  assert.ok(isSensitive(event({ kind: "password_reset", channel: "email" })));
  assert.ok(isSensitive(event({ kind: "transaction", type: "transfer", amountMinor: 100, currency: "INR", status: "approved" })), "any transfer");
  assert.ok(!isSensitive(charge(9_999)) && isSensitive(charge(10_000)), "card charges from ₹10,000");
  assert.equal(triggerOf(login, [sig("new_device", 0.6)]), null);
  assert.equal(triggerOf(login, [sig("impossible_travel", 0.7)]), "signal");
  assert.equal(triggerOf(charge(10_000), []), "sensitive");
});

test("C2: the strongest signal of each type, combined as noisy-OR, then the thresholds", () => {
  const stepUp = decide(login, [sig("new_device", 0.4), sig("new_device", 0.4), sig("shared_device", 0.5)], profile);
  assert.deepEqual([stepUp.action, stepUp.risk, stepUp.used.map((s) => s.type)], ["STEP_UP", 0.7, ["shared_device", "new_device"]], "one new_device, not two");
  assert.equal(decide(login, [sig("card_testing", 0.8)], profile).action, "BLOCK", "0.8 is a BLOCK");
  assert.equal(decide(login, [sig("sensitive_change", 0.4)], profile).action, "ALLOW");
  const none = decide(login, [], profile);
  assert.deepEqual([none.action, none.risk], ["ALLOW", 0]);
  assert.match(none.reasoning, /^ALLOW: no risk signals visible/);
});

test("C2: a device in the profile gets a code where any other is blocked, and the other caps' reasons come first", () => {
  const reset = [sig("login_after_support_reset", 0.7), sig("new_device", 0.4)]; // seed 42's acc_0129, blocked live on the owner's own phone
  const capped = decide(atHome, reset, profile);
  assert.deepEqual([capped.action, capped.cap, capped.risk, policyRule(capped)], ["STEP_UP", "known-device", 0.82, "policy.known-device-cap"]);
  assert.match(capped.reasoning, /Policy: risk of 0.8 or more is blocked. The device is in the account's profile, so it's capped at STEP-UP/);
  assert.equal(decide(login, reset, profile).action, "BLOCK");
  assert.equal(decide(atHome, reset, undefined).action, "BLOCK", "no profile, no known device");
  assert.equal(decide(atHome, [sig("pattern_match", 0.9, { ruleId: "device.pattern-probation" })], profile).cap, "probation");
  assert.equal(decide(atHome, [sig("impossible_travel", 0.7)], profile).cap, undefined, "0.7 asks for a code anyway");
});

test("L6: a pattern on probation can ask for a code but never cause a BLOCK; the other signals' own BLOCK stands, and a proven pattern blocks", () => {
  const match = (ruleId: string) => sig("pattern_match", 0.9, { ruleId });
  const probation = decide(login, [match("device.pattern-probation"), sig("new_device", 0.4)], profile);
  assert.deepEqual([probation.action, probation.cap, probation.risk], ["STEP_UP", "probation", 0.94]);
  assert.match(probation.reasoning, /^STEP-UP: risk 0.94 from pattern_match 0.9 .* Without the learned pattern, which is still on probation, the other signals don't reach 0.8/);
  assert.equal(policyRule(probation), "policy.probation-cap");
  const others = decide(login, [match("device.pattern-probation"), sig("new_device", 0.4), sig("shared_device", 0.7)], profile);
  assert.deepEqual([others.action, others.cap], ["BLOCK", undefined], "0.4 and 0.7 reach 0.8 without it");
  assert.equal(decide(login, [match("device.pattern-match")], profile).action, "BLOCK");
  const ai = sig("sensitive_change", 0.9, { ruleId: "device.ai-review.sensitive_change" });
  assert.deepEqual(capAction("BLOCK", login, [match("device.pattern-probation"), ai], [ai], profile), { action: "STEP_UP", cap: "probation" }, "the model's BLOCK too");
});

test("L7: a boost after a loss can ask for a code but never cause a BLOCK, and its code answers for it only where the rules alone would allow", () => {
  const boosted = { ...sig("new_device", 0.6), base: 0.4 };
  const code = decide(login, [boosted], profile);
  assert.deepEqual([code.action, code.risk, boostsBehind(code, login, [boosted], profile)], ["STEP_UP", 0.6, ["rule.new_device"]]);
  assert.match(code.reasoning, /from new_device 0\.6 \(rule\.new_device, boosted from 0\.4 after a loss: new_device seen\)/);
  const capped = [boosted, sig("shared_device", 0.5)];
  const lowered = decide(login, capped, profile);
  assert.deepEqual([lowered.action, lowered.cap, lowered.risk, policyRule(lowered)], ["STEP_UP", "boost", 0.8, "policy.boost-cap"]);
  assert.match(lowered.reasoning, /Without the boost its rules got after a loss, the signals don't reach 0.8/);
  assert.deepEqual(boostsBehind(lowered, login, capped, profile), [], "0.7 without the boost asks for a code anyway");
  const own = decide(login, [boosted, sig("shared_device", 0.7)], profile);
  assert.deepEqual([own.action, own.cap], ["BLOCK", undefined], "0.4 and 0.7 reach 0.8 without it");
});

test("C2: signals on strangers who share only the IP address can ask for a code but never cause a BLOCK; on the same device or payee they can", () => {
  const stranger = (type: SignalType, score: number, entities: RiskSignal["entities"]) => sig(type, score, { accountId: "acc_9", entities: { ip: client.ip, ...entities } });
  const byIp = [stranger("credential_stuffing", 0.8, { deviceId: "dev_9" })];
  const capped = decide(login, byIp, profile);
  assert.deepEqual([capped.action, capped.cap, capped.risk, policyRule(capped)], ["STEP_UP", "ip", 0.8, "policy.ip-cap"]);
  assert.match(capped.reasoning, /Policy: risk of 0.8 or more is blocked. Without the signals on other accounts that share only its IP address/);
  assert.equal(decide(login, [...byIp, sig("shared_device", 0.7)], profile).action, "STEP_UP", "the account's own 0.7 isn't enough");
  assert.equal(decide(login, [...byIp, sig("card_testing", 0.8)], profile).action, "BLOCK", "the account's own 0.8 is");
  assert.equal(decide(login, [stranger("credential_stuffing", 0.8, { deviceId: client.deviceId })], profile).action, "BLOCK", "a stranger's signal on this very device");
  const transfer = event({ kind: "transaction", type: "transfer", amountMinor: 100, currency: "INR", payeeId: "p_mule", status: "approved" });
  assert.equal(decide(transfer, [stranger("high_value_new_payee", 0.8, { payeeId: "p_mule" })], profile).action, "BLOCK", "or on this very payee");
});

test("R2: a code the device passed answers for the signals up to it: they can ask for another, but a BLOCK needs newer ones", () => {
  const [before, since] = [{ ts: "2026-11-03T09:00:00.000Z" }, { ts: "2026-11-03T09:40:00.000Z" }];
  const passedAt = "2026-11-03T09:30:00.000Z";
  const old = [sig("login_after_support_reset", 0.7, before), sig("weak_verification", 0.5, before)];
  assert.equal(decide(login, old, profile).action, "BLOCK", "no code yet");
  const answered = decide(login, old, profile, passedAt);
  assert.deepEqual([answered.action, answered.cap, answered.risk, policyRule(answered)], ["STEP_UP", "answered", 0.85, "policy.answered-cap"]);
  assert.match(answered.reasoning, /^STEP-UP: risk 0.85 .* Policy: risk of 0.8 or more is blocked. The device has passed a one-time code on the account/);
  assert.equal(decide(login, old, profile, before.ts).cap, "answered", "the code asked at the event's own door answers for its signals too");
  assert.deepEqual([decide(login, [...old, sig("shared_device", 0.7, since)], profile, passedAt).action], ["STEP_UP"], "0.7 since the code isn't enough");
  assert.equal(decide(login, [...old, sig("shared_device", 0.8, since)], profile, passedAt).action, "BLOCK");
  assert.equal(decide(login, [sig("weak_verification", 0.4, before)], profile, passedAt).action, "ALLOW", "a cap never raises an action");
});

test("the reasoning names each signal, its rule and its account, and the input order changes nothing", () => {
  const signals = [sig("shared_device", 0.7, { accountId: "acc_9", evidence: "device used by 2 other accounts in 7 days" }), sig("new_device", 0.4)];
  const verdict = decide(login, signals, profile);
  assert.equal(verdict.reasoning, "BLOCK: risk 0.82 from shared_device 0.7 on acc_9 (rule.shared_device: device used by 2 other accounts in 7 days); "
    + "new_device 0.4 (rule.new_device: new_device seen). Policy: risk of 0.8 or more is blocked.");
  assert.deepEqual(decide(login, [...signals].reverse(), profile), verdict);
  const tie = [sig("new_device", 0.4, { ts: "2026-11-03T08:00:00.000Z" }), sig("new_device", 0.4, { ts: "2026-11-03T09:30:00.000Z" })];
  assert.equal(decide(login, tie, profile).used[0]!.ts, "2026-11-03T09:30:00.000Z", "a tie goes to the newer signal");
  assert.deepEqual(decide(login, [...tie].reverse(), profile), decide(login, tie, profile));
});

test("the agents' models can't ask for a code on weak signals alone, nor block on their own signals", () => {
  const ai = (type: SignalType, score: number) => sig(type, score, { ruleId: `device.ai-review.${type}` });
  const weak = decide(login, [ai("new_device", 0.6)], profile);
  assert.deepEqual([weak.action, weak.cap, weak.risk], ["ALLOW", "ai-weak", 0.6], "a 0.6 model signal alone is allowed");
  assert.match(weak.reasoning, /It leans on weak signals from the agents' models, so it's allowed/);
  assert.deepEqual(decide(login, [ai("new_device", 0.7)], profile).action, "STEP_UP", "0.7 from a model is enough for a code");
  assert.deepEqual(decide(login, [sig("shared_device", 0.5), ai("new_device", 0.4)], profile).action, "STEP_UP", "the rules' own 0.5 is enough");
  const twoWeak = decide(login, [ai("new_device", 0.6), ai("shared_device", 0.6)], profile);
  assert.deepEqual([twoWeak.risk, twoWeak.action, twoWeak.cap], [0.84, "ALLOW", "ai-weak"], "weak model signals don't add up to a code or a block");
  const strong = decide(login, [ai("new_device", 0.9)], profile);
  assert.deepEqual([strong.action, strong.cap], ["STEP_UP", "ai"], "a strong model signal alone is a code, never a block");
});
