import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import { RARE_UA } from "../generator/world.js";
import { browserShares } from "../runner/replay.js";
import type { TripwireEvent } from "../types.js";
import { type Known, matchesLogin, measureCase, measuredKeys, type Pattern, wouldHaveMatched } from "./indicators.js";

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
