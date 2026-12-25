import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import { RARE_UA } from "../generator/world.js";
import { browserShares } from "../runner/replay.js";
import type { TripwireEvent } from "../types.js";
import { type Known, matchesLogin, matchesPayee, matchesSequence, measureCase, measuredKeys, type Pattern, wouldHaveMatched } from "./indicators.js";

// Seed 42's real stream: s1 and s5 are one attacker, and three customers own a desktop with the same rare browser string.
const stream = generate(42);
const label = new Map(stream.labels.map((l) => [l.eventId, l]));
const profiles = new Map(stream.accounts.map((a) => [a.id, a]));
const known: Known = { share: browserShares(stream.accounts), device: (acc, dev) => profiles.get(acc)?.knownDevices.some((d) => d.id === dev) === true };
const victimStep = (chain: string, step: number) =>
  stream.events.find((e) => label.get(e.id)?.chainId === chain && label.get(e.id)?.role === "victim" && label.get(e.id)?.step === step)!;
const upTo = (e: TripwireEvent) => stream.events.filter((x) => x.ts <= e.ts);
const s1Change = victimStep("s1", 3); // where the rules stop s1: its email change
const s5Login = victimStep("s5", 2);

test("s1's case, closed at its email change: the rare browser, the spray on 16 accounts about 40 s apart, and the sequence", () => {
  const i = measureCase(s1Change, upTo(s1Change), known);
  assert.equal(i.browser?.userAgent, RARE_UA);
  assert.ok(i.browser!.share < 0.02, `share ${i.browser!.share}`);
  assert.equal(i.spray?.accounts, 16);
  assert.ok(i.spray!.medianGapS >= 30 && i.spray!.medianGapS <= 50, `gap ${i.spray!.medianGapS}`);
  assert.equal(i.newDevice, false, "the attacker's device logged in a few minutes earlier");
  assert.deepEqual(i.sequence, ["failed login", "failed login", "login", "email change"]);
  assert.deepEqual(measuredKeys(i), ["browser", "spray", "sequence"]);
});

test("s1's pattern matches s5's login; no customer's rare-browser login matches it, and it would have matched nothing before s1", () => {
  const p: Pattern = { keys: ["browser", "spray"], indicators: measureCase(s1Change, upTo(s1Change), known) };
  assert.ok(matchesLogin(p, s5Login, upTo(s5Login), known));
  const customers = stream.events.filter((e) => e.kind === "login" && e.success && e.userAgent === RARE_UA && !label.get(e.id)?.attack);
  assert.equal(customers.length, 10);
  assert.deepEqual(customers.filter((e) => matchesLogin(p, e, upTo(e), known)).map((e) => e.id), []);
  assert.deepEqual(wouldHaveMatched(p, s1Change, upTo(s1Change), known), []);
});

test("a pattern on the browser string alone would have matched 4 customer logins before s1: the count the approver sees", () => {
  const browserOnly: Pattern = { keys: ["browser"], indicators: measureCase(s1Change, upTo(s1Change), known) };
  const matched = wouldHaveMatched(browserOnly, s1Change, upTo(s1Change), known);
  assert.equal(matched.length, 4);
  assert.ok(matched.every((id) => !label.get(id)?.attack));
});

test("closed at its login instead, s1's case has a new device too, and that pattern still matches s5's login", () => {
  const s1Login = victimStep("s1", 2);
  const i = measureCase(s1Login, upTo(s1Login), known);
  assert.equal(i.newDevice, true);
  const p: Pattern = { keys: ["browser", "spray", "newDevice"], indicators: i };
  assert.ok(matchesLogin(p, s5Login, upTo(s5Login), known));
  assert.equal(matchesLogin(p, victimStep("s5", 1), upTo(s5Login), known), false, "a failed login never matches");
});

test("a payee pattern matches a payment to a payee that was new to its case, and is new to this account too", () => {
  const p: Pattern = { keys: ["payees"], indicators: { payees: [{ id: "bnk_mule", isNew: true }, { id: "bnk_rent", isNew: false }], sequence: [] } };
  const pay = (payeeId: string, payeeIsNew: boolean) => ({ kind: "transaction", type: "transfer", payeeId, payeeIsNew }) as TripwireEvent;
  assert.ok(matchesPayee(p, pay("bnk_mule", true)));
  assert.equal(matchesPayee(p, pay("bnk_mule", false)), false, "this account has paid it before");
  assert.equal(matchesPayee(p, pay("bnk_rent", true)), false, "the victim's own landlord");
  assert.equal(matchesPayee({ ...p, keys: ["sequence"] }, pay("bnk_mule", true)), false, "the analyst didn't pick payees");
});

test("a sequence pattern matches the payment or credential change that completes its steps, in order, within the hour", () => {
  const step = (id: string, min: number, body: object) =>
    ({ id, ts: new Date(Date.UTC(2026, 10, 5, 10, min)).toISOString(), accountId: "acc_x", deviceId: "dev_x", userAgent: "ua", ...body }) as TripwireEvent;
  const [login, email] = [step("a", 0, { kind: "login", success: true }), step("b", 5, { kind: "account_change", field: "email" })];
  const [charge, out] = [step("c", 6, { kind: "transaction", type: "card_charge" }), step("d", 7, { kind: "transaction", type: "payout" })];
  const pattern = (...keys: Pattern["keys"]): Pattern =>
    ({ keys: ["sequence", ...keys], indicators: { browser: { userAgent: "ua", share: 0.001 }, newDevice: true, payees: [], sequence: ["login", "email change", "payout"] } });
  const nowhere: Known = { share: () => 0.001, device: () => false };
  const matches = (seen: TripwireEvent[], e = out, p = pattern(), where = nowhere) => matchesSequence(p, e, seen, where);
  assert.ok(matches([login, email, charge]), "other events may come between");
  assert.equal(matches([login, charge]), false, "a step is missing");
  assert.equal(matches([email, { ...login, ts: charge.ts }]), false, "out of order");
  assert.equal(matches([login, { ...email, accountId: "acc_y" } as TripwireEvent]), false, "another account's step");
  assert.equal(matches([login, email], { ...out, ts: "2026-11-05T11:01:00.000Z" }), false, "the login is over an hour old");
  assert.equal(matches([login, email], charge), false, "not its last step");
  assert.ok(matches([login, email], out, pattern("browser")));
  assert.equal(matches([login, email], { ...out, userAgent: "another" } as TripwireEvent, pattern("browser")), false);
  assert.ok(matches([{ ...login, deviceId: "dev_home" } as TripwireEvent, { ...email, deviceId: "dev_home" } as TripwireEvent], out, pattern("newDevice")));
  assert.equal(matches([login, email], out, pattern("newDevice")), false, "the device was already used on the account");
});

test("what a pattern would have matched before its case counts payments and sequences as well as logins", () => {
  const ring = stream.events.filter((e) => e.kind === "transaction" && label.get(e.id)?.chainId?.startsWith("s4-"));
  const closing = ring.at(-1)!;
  const p: Pattern = { keys: ["payees"], indicators: measureCase(closing, upTo(closing), known) };
  assert.deepEqual(wouldHaveMatched(p, closing, upTo(closing), known), ring.slice(0, -1).map((e) => e.id), "the ring's four earlier payments to the same account");
});
