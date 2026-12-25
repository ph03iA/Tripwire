import assert from "node:assert/strict";
import { test } from "node:test";
import { keyOf } from "../agents/judgment.js";
import { generate } from "../generator/generate.js";
import { dryDocuments, dryMeko } from "../meko/dry.js";
import type { Mcp } from "../meko/mcp.js";
import type { Label, TripwireEvent } from "../types.js";
import type { Decider } from "./decider.js";
import { replay, replayStream, type RunRecord } from "./replay.js";
import { silentReviewer } from "./review.js";

const { events, labels, accounts } = generate(42);
let cached: RunRecord | undefined;
const run = async () => (cached ??= await replay(42));

const victimEvents = (chainId: string, step: number) =>
  labels.filter((l) => l.chainId === chainId && l.role === "victim" && l.step === step).map((l) => l.eventId);

/** "ruleId score" for every shared signal on a victim's events in one phase of a chain. */
async function signalsAt(chainId: string, step: number): Promise<string[]> {
  const ids = new Set(victimEvents(chainId, step));
  return (await run()).signals.filter((s) => ids.has(s.eventId)).map((s) => `${s.ruleId} ${s.score}`);
}

test("an OFF replay of seed 42 completes over every event", async () => {
  const record = await run();
  assert.equal(record.error, undefined);
  assert.equal(record.status, "ok");
  assert.equal(record.events, events.length, "every event is stored or refused");
  assert.ok(record.signals.every((s) => s.score >= 0.4), "only findings of 0.4 or more are shared");
});

test("s2: each phase up to the stop leaves a signal, and the transfer after it is refused", async () => {
  assert.deepEqual((await signalsAt("s2", 1)).sort(), ["support.caller-mismatch 0.4", "support.weak-verification 0.5"]);
  assert.ok((await signalsAt("s2", 2)).includes("device.new-after-reset 0.6"));
  assert.ok((await signalsAt("s2", 3)).includes("login.after-support-reset 0.7"));
  const [transfer] = victimEvents("s2", 4);
  assert.deepEqual((await run()).denied.filter((d) => d.eventId === transfer).map((d) => d.rule), ["lock.device"]);
});

test("s3: card checks, then the cash-out", async () => {
  assert.ok((await signalsAt("s3", 1)).includes("txn.card-testing 0.6"));
  assert.ok((await signalsAt("s3", 2)).includes("txn.cash-out-after-testing 0.8"));
});

test("s4: the device agent sees the ring grow, account by account", async () => {
  const shared = async (chain: string) => (await signalsAt(chain, 1)).filter((s) => s.startsWith("device.shared"));
  assert.deepEqual(await shared("s4-1"), []);
  assert.deepEqual(await Promise.all(["s4-2", "s4-3", "s4-4", "s4-5"].map(shared)),
    [["device.shared 0.5"], ["device.shared 0.7"], ["device.shared 0.8"], ["device.shared 0.8"]]);
});

test("s1/s5: low and slow, so no burst; in OFF the support agent can't see the new device", async () => {
  const attacked = new Set(labels.flatMap((l, i) => (l.chainId === "s1" || l.chainId === "s5" ? [events[i]!.accountId] : [])));
  const record = await run();
  const burst = record.findings.filter((f) => f.ruleId === "login.failure-burst" && attacked.has(events.find((e) => e.id === f.eventId)!.accountId));
  assert.deepEqual(burst, []);
  for (const chain of ["s1", "s5"]) {
    const atChange = await signalsAt(chain, 3);
    assert.ok(atChange.includes("support.sensitive-change 0.4"), `${chain}: ${atChange}`);
    assert.ok(!atChange.includes("support.change-after-new-device 0.6"), `${chain}: OFF mode leaked another agent's signal`);
    assert.ok((await signalsAt(chain, 4)).includes("txn.payout-new-bank 0.6"));
  }
});

test("OFF: every chain is stopped where the design's OFF column expects, with no false-positive BLOCK", async () => {
  const { metrics } = await run();
  assert.deepEqual(Object.fromEntries(metrics!.chains.map((c) => [c.chainId, c.stoppedAt])),
    { s1: 4, s2: 3, s3: 2, "s4-1": null, "s4-2": null, "s4-3": null, "s4-4": null, "s4-5": null, s5: 4 });
  assert.equal(metrics!.caughtEarly, 1, "only s2, at its login");
  assert.equal(metrics!.legitBlocks, 0);
  assert.equal(metrics!.legitSensitiveBlocks, 0);
  assert.equal(metrics!.legitRefused, 0);
});

test("s6: the traveler trips impossible travel, is stepped up, passes, and is never blocked", async () => {
  const trip = labels.filter((l) => l.scenario === "s6_traveler").map((l) => l.eventId);
  const record = await run();
  assert.ok(record.signals.some((s) => s.eventId === trip[1] && s.ruleId === "login.impossible-travel"), "the Bangkok login");
  assert.deepEqual(record.decisions.filter((d) => trip.includes(d.eventId)).map((d) => [d.eventId, d.action, d.outcome]),
    [[trip[1], "STEP_UP", "passed"]]);
});

test("the same seed replays to the same findings and decisions", async () => {
  const again = await replay(42);
  const decisions = (r: RunRecord) => r.decisions.map((d) => ({ ...d, latencyMs: 0 })); // wall time is the one thing that varies
  assert.deepEqual(again.findings, (await run()).findings);
  assert.deepEqual(decisions(again), decisions(await run()));
});

const legit = (stream: TripwireEvent[], attacks: string[] = []): Label[] =>
  stream.map((e) => ({ eventId: e.id, scenario: "normal", attack: attacks.includes(e.id) }));

test("a broken input fails the run and says why, instead of passing as a partial run", async () => {
  const three = events.slice(0, 3);
  const record = await replayStream({ seed: 0, events: three, labels: legit(three), accounts: accounts.slice(0, 1) });
  assert.equal(record.status, "failed");
  assert.match(record.error ?? "", /has no profile/);
  assert.equal(record.events, 0);
  const unlabelled = await replayStream({ seed: 0, events: three, labels: [], accounts });
  assert.match(unlabelled.error ?? "", /has no label/);
  assert.equal(unlabelled.metrics, undefined, "a failed run carries no metrics");
});

// Hand-built events for two real accounts, on the first one's own phone at home unless a device is given.
const [acc, other] = [accounts[0]!, accounts[1]!];
const own = { accountId: acc.id, ip: "49.36.1.1", geo: acc.home, deviceId: acc.knownDevices[0]!.id, userAgent: acc.knownDevices[0]!.userAgent };
const reset = (id: string, ts: string) => ({ ...own, id, ts, kind: "password_reset", channel: "support" }) as TripwireEvent;
const login = (id: string, ts: string, extra: object = {}) => ({ ...own, id, ts, kind: "login", success: true, method: "password", ...extra }) as TripwireEvent;
const payout = (id: string, ts: string, extra: object = {}) =>
  ({ ...own, id, ts, kind: "transaction", type: "payout", amountMinor: 2_000_000, currency: "INR", payeeId: "bnk_new", payeeIsNew: true,
    status: "approved", ...extra }) as TripwireEvent;

test("out-of-order input fails before anything is scored, instead of using future evidence", async () => {
  // Regression: a login at 01:10 used to score login.after-support-reset (0.7) from a reset at 01:30.
  const backwards = [reset("r", "2026-11-03T01:30:00.000Z"), login("l", "2026-11-03T01:10:00.000Z")];
  const record = await replayStream({ seed: 0, accounts: [acc], events: backwards, labels: legit(backwards) });
  assert.equal(record.status, "failed");
  assert.match(record.error ?? "", /time order/);
  assert.deepEqual(record.findings, []);

  const together = [reset("r", "2026-11-03T01:30:00.000Z"), login("l", "2026-11-03T01:30:00.000Z")];
  const sameTime = await replayStream({ seed: 0, accounts: [acc], events: together, labels: legit(together) });
  assert.equal(sameTime.status, "ok", "equal timestamps keep their input order");
});

test("a failed insert publishes nothing from that event, so the record's counts agree", async () => {
  const single = [payout("dup", "2026-11-03T05:00:00.000Z")];
  const double = [...single, payout("dup", "2026-11-03T05:01:00.000Z")];
  const one = await replayStream({ seed: 0, accounts: [acc], events: single, labels: legit(single) });
  const twice = await replayStream({ seed: 0, accounts: [acc], events: double, labels: legit(double) });
  assert.equal(twice.status, "failed");
  assert.equal(twice.events, 1);
  assert.equal(twice.signals.length, one.signals.length, "only the stored event's signals");
  assert.equal(twice.findings.length, one.findings.length, "only the stored event's findings");
});

test("a failed step-up stops the attacker: their device is refused everywhere, and the account asks unverified devices for a code", async () => {
  const big = (deviceId: string) => ({ amountMinor: 6_000_000, deviceId }); // ₹60,000 to a new bank: 0.6, so a STEP-UP
  const stream = [
    payout("z1", "2026-11-03T04:00:00.000Z", big("dev_new_phone")), // the owner on a new phone: passes, so it's verified
    payout("p1", "2026-11-03T05:00:00.000Z", big("dev_thief")), // the attacker: fails, so the account and dev_thief are locked
    login("l1", "2026-11-03T05:10:00.000Z", { accountId: other.id, deviceId: "dev_thief" }), // the thief's device, another account
    payout("p2", "2026-11-03T05:20:00.000Z", big("dev_unknown")), // an attacker on a device the account never verified: fails the code
    payout("p3", "2026-11-03T05:30:00.000Z", big("dev_new_phone")), // the verified phone gets no code at the door
    payout("p4", "2026-11-03T05:40:00.000Z", big("dev_newer_phone")), // the owner on another new phone: passes the code at the door
  ];
  const record = await replayStream({ seed: 0, accounts: [acc, other], events: stream, labels: legit(stream, ["p1", "l1", "p2"]) });
  assert.equal(record.error, undefined);
  assert.deepEqual(record.decisions.map((d) => [d.eventId, d.action, d.outcome]),
    [["z1", "STEP_UP", "passed"], ["p1", "STEP_UP", "failed"], ["p3", "STEP_UP", "passed"], ["p4", "STEP_UP", "passed"]]);
  assert.deepEqual(record.denied.map((d) => [d.eventId, d.rule, d.stopEventId]), [["l1", "lock.device", "p1"], ["p2", "lock.unverified-device", "p1"]]);
  assert.deepEqual(record.stepUps.map((s) => [s.id, s.passed]), [["z1-otp", true], ["p1-otp", false], ["p2-otp", false], ["p3-otp", true], ["p4-otp", true]],
    "one code per event: p4's STEP-UP is answered by the code it passed at the door");
  assert.equal(record.events, stream.length);
});

test("R2: a blocked device back on its account gets one recovery code: the owner is let back in and the BLOCK is marked a mistake, an attacker stays out", async () => {
  // Three card checks, then a ₹45,000 charge: 0.8 (txn.cash-out-after-testing), so a BLOCK whoever is behind it.
  const story = (accountId: string, deviceId: string): TripwireEvent[] => {
    const charge = (n: number, amountMinor: number) => ({ ...own, accountId, deviceId, id: `${accountId}-${amountMinor > 100 ? "out" : n}`, ts: `2026-11-03T05:0${n}:00.000Z`,
      kind: "transaction", type: "card_charge", amountMinor, currency: "INR", merchantId: `m${n}`, status: "approved" }) as TripwireEvent;
    const back = (name: string, min: number, success: boolean) => login(`${accountId}-${name}`, `2026-11-03T05:${min}:00.000Z`, { accountId, deviceId, success });
    return [charge(1, 100), charge(2, 100), charge(3, 100), charge(6, 4_500_000), back("no", 10, false), back("in", 11, true), back("again", 12, true)];
  };
  const [owner, thief] = [story(acc.id, "dev_owner"), story(other.id, "dev_thief")];
  const stream = [...owner, ...thief].sort((a, b) => a.ts.localeCompare(b.ts));
  const record = await replayStream({ seed: 0, accounts: [acc, other], events: stream, labels: legit(stream, thief.map((e) => e.id)) });
  assert.equal(record.error, undefined);
  const block = (id: string) => record.decisions.find((d) => d.eventId === `${id}-out`)!;
  assert.deepEqual([block(acc.id).action, block(acc.id).recovery], ["BLOCK", { eventId: `${acc.id}-in`, passed: true }]);
  assert.deepEqual([block(other.id).action, block(other.id).recovery], ["BLOCK", { eventId: `${other.id}-in`, passed: false }]);
  const denied = (id: string) => record.denied.filter((d) => d.accountId === id).map((d) => [d.eventId, d.rule, d.stopEventId]);
  assert.deepEqual(denied(acc.id), [[`${acc.id}-no`, "lock.device", `${acc.id}-out`]], "only the login the password check refused");
  assert.deepEqual(denied(other.id), [[`${other.id}-no`, "lock.device", `${other.id}-out`], [`${other.id}-in`, "lock.recovery", `${other.id}-out`],
    [`${other.id}-again`, "lock.device", `${other.id}-out`]], "one code, then refused");
  assert.deepEqual(record.stepUps.map((s) => s.id).sort(), [`${acc.id}-in-otp`, `${other.id}-in-otp`].sort());
});

// ON mode, against the in-process stand-in for Meko: the same pipeline a live run takes, with ideal search. Like the CLI, it learns.
const onDryOptions = (mcp: Mcp, learning = true) => ({ mode: "dry" as const, mcp, datapacks: { signals: "dry-signals", patterns: "dry-patterns" },
  documents: dryDocuments(), wait: async () => {}, ...(learning && { learning: { datapackName: "dry-patterns" } }) });
const dry = dryMeko();
let dryRun: RunRecord | undefined;
const onDry = async () => (dryRun ??= await replayStream({ seed: 42, events, labels, accounts },
  onDryOptions(dry)));
const phase = (chainId: string) => async (r: RunRecord) => r.metrics!.chains.find((c) => c.chainId === chainId)!.stoppedAt;

test("ON (dry): shared signals stop s2 at the reset and s1 at the email change, a phase earlier than OFF; s5 too, without learning", async () => {
  const [on, off] = [await onDry(), await run()];
  const unlearned = await replayStream({ seed: 42, events, labels, accounts }, onDryOptions(dryMeko(), false));
  assert.deepEqual([on.error, unlearned.error, on.meko], [undefined, undefined, "dry"]);
  assert.deepEqual(await Promise.all(["s1", "s2", "s5"].map((c) => phase(c)(unlearned))), [3, 2, 3]);
  assert.deepEqual(await Promise.all(["s1", "s2", "s5"].map((c) => phase(c)(on))), [3, 2, 2], "with s1's pattern learned, s5 is stopped at its login");
  assert.deepEqual(await Promise.all(["s1", "s2", "s5"].map((c) => phase(c)(off))), [4, 3, 4]);
  assert.ok(unlearned.metrics!.prevented > off.metrics!.prevented && unlearned.metrics!.caughtEarly > off.metrics!.caughtEarly);
  assert.equal(unlearned.cases, undefined, "without learning, no case closes");
});

test("ON (dry): every STEP-UP and BLOCK has its own trace turn, and every other event is in the allow ledger (C4, C5)", async () => {
  const record = await onDry();
  const flagged = record.decisions.filter((d) => d.action !== "ALLOW");
  for (const d of flagged) {
    const turns = dry.conversations.get(d.conversationId!)!.messages.filter((m) => m.output.startsWith(`Decision for ${d.eventId}\n`));
    assert.equal(turns.length, 1, d.eventId);
    assert.deepEqual(d.quotes.map((q) => q.documentId), [dryDocuments().playbooks[0], dryDocuments().policy], "a playbook passage, then the policy's");
    assert.equal(d.missingQuotes, undefined);
    assert.ok(d.retrievals.every((r) => r.conversationId === d.conversationId), "searches are filed under the case (K11)");
  }
  const ledger = dry.conversations.get(record.conversations!.ledger)!.messages.map((m) => m.output).join("\n");
  const listed = new Set(ledger.match(/\bevt_\d{6}\b/g));
  const own = new Set(flagged.map((d) => d.eventId));
  assert.deepEqual(events.filter((e) => !own.has(e.id) && !listed.has(e.id)).map((e) => e.id), [], "no event is left out");
  assert.ok(record.denied.length > 0 && record.denied.every((d) => ledger.includes(`${d.eventId} ${d.accountId}`)));
  const inputs = new Set([...dry.conversations.values()].flatMap((c) => c.messages.map((m) => m.input)));
  assert.equal(inputs.size, 2, "R8: every turn's user input is one of two fixed, fact-free lines");
});

test("ON (dry): the hygiene audit leaves only this run's signals, and the same seed gives the same decisions", async () => {
  const record = await onDry();
  assert.ok(record.audit?.passed && record.audit.kept === record.signals.length, JSON.stringify(record.audit));
  assert.ok(record.audit.deleted > 0, "the memories Meko mined from turns were deleted");
  assert.deepEqual(new Set(dry.memories.keys()), new Set(record.signals.map((s) => s.memoryId)));
  const again = await replayStream({ seed: 42, events, labels, accounts },
    onDryOptions(dryMeko()));
  // A run's conversation IDs are hashed from its run ID, which carries the start time, so they're the one other thing that differs.
  const comparable = (r: RunRecord) => r.decisions.map((d) => ({ ...d, latencyMs: 0, conversationId: "",
    retrievals: d.retrievals.map((x) => ({ ...x, conversationId: "" })) }));
  assert.deepEqual(comparable(again), comparable(record));
  // A reviewed draft names its approval conversation, so only its first version's hash compares.
  const comparableCases = (r: RunRecord) => r.cases!.map((c) => ({ ...c, review: c.review && { ...c.review, approvalConversation: "" },
    versions: { ...c.versions, draft: c.versions.draft.slice(0, 1) } }));
  assert.deepEqual(comparableCases(again), comparableCases(record), "the same cases, drafts, reviews and artifact hashes");
});

test("ON (dry), learning: a case closes at a stop on a successful login or a payment or credential change, or a day after money leaves (L1, L2)", async () => {
  const record = await onDry();
  const label = new Map(labels.map((l) => [l.eventId, l]));
  const caseOf = (chainId: string) => record.cases!.find((c) => label.get(c.closedBy)?.chainId === chainId)!;
  const [s1, s5, lost] = [caseOf("s1"), caseOf("s5"), caseOf("s4-1")];
  assert.deepEqual([s1.closedBy, s1.reason, s1.keys, s1.wouldHaveMatched, s1.draftedBy], [victimEvents("s1", 3)[0], "stopped", ["browser", "spray"], [], "template"]);
  assert.deepEqual([s5.closedBy, s5.keys, s5.wouldHaveMatched], [victimEvents("s5", 2)[0], ["browser", "spray", "newDevice"], victimEvents("s1", 2)],
    "s5's case closes at its login, and its pattern would have matched one login before it: s1's");
  const payment = events.find((e) => e.id === victimEvents("s4-1", 2)[0])!;
  assert.deepEqual([lost.closedBy, lost.reason, lost.closedAt], [payment.id, "money lost", new Date(Date.parse(payment.ts) + 24 * 60 * 60_000).toISOString()]);
  const byId = new Map(events.map((e) => [e.id, e]));
  assert.ok(record.cases!.every((c) => byId.get(c.closedBy)!.kind !== "login" || (byId.get(c.closedBy) as { success: boolean }).success),
    "no case closes on a failed login");
  assert.equal(new Set(record.cases!.map((c) => c.accountId)).size, record.cases!.length, "one case per account");
  for (const c of record.cases!) {
    const versions = 1 + (c.review ? 1 : 0) + (c.provenBy ? 1 : 0);
    assert.deepEqual([c.versions.draft.length, c.versions.report.length], [versions, 1], `${c.accountId}: a version for each change (L2)`);
    const draft = JSON.parse(dry.artifacts.get(c.versions.draft[0]!)!.text);
    assert.deepEqual([draft.status, draft.pattern.keys, draft.wouldHaveMatched], ["draft", c.keys, c.wouldHaveMatched]);
    assert.ok(dry.artifacts.get(c.versions.report[0]!)!.text.startsWith(`# ${c.title}\n`));
  }
  assert.equal((await run()).cases, undefined, "OFF never learns");
});

test("ON (dry), learning: a failed code or a reported loss approves a case's pattern, a recovery code settles a BLOCK's, and every other draft waits (R2, L3, L4)", async () => {
  const record = await onDry();
  const label = new Map(labels.map((l) => [l.eventId, l]));
  const withStatus = (status: string) => record.cases!.filter((c) => c.status === status).map((c) => label.get(c.closedBy)?.chainId ?? "legit");
  assert.deepEqual(withStatus("approved"), ["s1", "s2", "s4-2", "s4-1", "s5"]);
  assert.deepEqual(withStatus("draft"), ["s3"], "a BLOCK alone confirms nothing, and its device never came back");
  assert.deepEqual(withStatus("rejected"), []);
  const returned = victimEvents("s2", 3)[0]!;
  for (const c of record.cases!.filter((x) => x.status === "approved")) {
    const [s2, code] = [label.get(c.closedBy)?.chainId === "s2", c.reason === "money lost" ? "loss reported for" : "code failed at"];
    assert.deepEqual([c.review!.at, c.review!.by], [s2 ? events.find((e) => e.id === returned)!.ts : c.closedAt, "Tripwire"]);
    assert.equal(c.review!.reason, `from evidence: ${s2 ? `recovery code failed at ${returned}` : `${code} ${c.closedBy}`}`);
    const latest = JSON.parse(dry.artifacts.get(c.versions.draft.at(-1)!)!.text);
    assert.deepEqual([latest.status, latest.review, latest.standing, latest.provenBy], [c.status, c.review, c.standing, c.provenBy], "the latest version says where it stands (L2, L6)");
  }
  assert.ok(record.cases!.filter((c) => c.status === "draft").every((c) => c.waits && !c.review && !c.standing));
  // G3: every promoted pattern has its approval, an approved case, and is linked to that case's approval conversation.
  const approved = record.cases!.filter((c) => c.status === "approved");
  assert.deepEqual(new Set(dry.promoted.keys()), new Set(approved.map((c) => c.review!.memoryId)));
  for (const c of approved) {
    const m = dry.promoted.get(c.review!.memoryId!)!;
    assert.equal(m.conversation_id, c.review!.approvalConversation);
    assert.deepEqual(dry.conversations.get(m.conversation_id)!.messages, [], "no turns, so Meko mines nothing from it (K6)");
    assert.ok(m.data.startsWith(`[pattern] Approved attack pattern from case ${c.accountId}, `), m.data);
    assert.deepEqual(JSON.parse(m.data.slice(m.data.lastIndexOf("Pattern: ") + "Pattern: ".length)).keys, c.keys);
  }
  const s5Login = events.find((e) => e.id === victimEvents("s5", 2)[0])!;
  assert.ok(approved[0]!.review!.at < s5Login.ts, "s1's pattern is promoted before s5's login");
});

test("C2: the two customers seed 42 would block on their own phones get a code instead, which they pass", async () => {
  const capped = (await onDry()).decisions.filter((d) => d.rulesApplied.at(-1) === "policy.known-device-cap");
  assert.deepEqual(capped.slice(0, 2).map((d) => [d.accountId, d.outcome]), [["acc_0113", "passed"], ["acc_0129", "passed"]]);
  assert.ok(capped.every((d) => d.outcome === "passed"), "no attacker is on a device in the profile");
});

test("ON (dry), learning: s5 is stopped at its login by a code it fails, on a match of s1's pattern, which that proves; no other login matches (A6, L6)", async () => {
  const record = await onDry();
  const label = new Map(labels.map((l) => [l.eventId, l]));
  const s1 = record.cases!.find((c) => label.get(c.closedBy)?.chainId === "s1")!;
  const s5Login = victimEvents("s5", 2)[0]!;
  const d = record.decisions.find((x) => x.eventId === s5Login)!;
  assert.deepEqual([d.action, d.outcome, d.risk, d.rulesApplied.at(-1)], ["STEP_UP", "failed", 0.96, "policy.probation-cap"]);
  assert.ok(d.signalsUsed.includes(`${s5Login}/device.pattern-probation`));
  assert.deepEqual([s1.standing, s1.provenBy], ["proven", s5Login]);
  const signal = record.signals.find((s) => s.eventId === s5Login && s.type === "pattern_match")!;
  assert.deepEqual([signal.agent, signal.score], ["device", 0.9]);
  assert.ok(signal.evidence.includes(`case ${s1.accountId} (memory ${s1.review!.memoryId})`), signal.evidence);
  const searches = record.retrievals!.filter((r) => r.agent === "tripwire:device" && r.tool === "knowledgebase_search");
  assert.deepEqual(searches.filter((r) => r.usedIds.length).map((r) => [r.eventId, r.usedIds]), [[s5Login, [s1.review!.memoryId]]],
    "the decoys that share the browser string get the pattern back, and don't match");
  assert.ok(searches.filter((r) => r.returnedIds.length).length > 1);
  const byId = new Map(events.map((e) => [e.id, e]));
  assert.ok(searches.every((r) => byId.get(r.eventId)!.ts > s1.review!.at), "no search while there's no approved pattern to find");
  for (const r of searches) {
    const e = byId.get(r.eventId) as { kind: string; success?: boolean };
    assert.ok(e.kind === "login" && e.success && record.findings.some((f) => f.eventId === r.eventId && f.ruleId === "device.rare-ua"), r.eventId);
    assert.equal(r.datapack, "dry-patterns");
  }
  assert.equal(record.decisions.filter((x) => x.signalsUsed.some((s) => /\/device\.pattern-(match|probation)$/.test(s))).length, 1);
});

test("ON (dry), learning: seed 42's one loss boosts the rule that saw it, and the first customer it asks for a code undoes the boost (L7)", async () => {
  const record = await onDry();
  const payment = events.find((e) => e.id === victimEvents("s4-1", 2)[0])!;
  const at = new Date(Date.parse(payment.ts) + 24 * 60 * 60_000).toISOString();
  assert.deepEqual(record.boosts, [{ ruleId: "device.new-device", lossId: payment.id, at, undoneBy: "evt_001484" }]);
  const asked = record.decisions.find((d) => d.eventId === "evt_001484")!;
  assert.deepEqual([asked.action, asked.outcome, asked.risk, asked.boosted], ["STEP_UP", "passed", 0.6, { "evt_001188/device.new-device": 0.6 }]);
  assert.ok(record.decisions.every((d) => !d.boosted || (d.ts >= at && d.ts <= asked.ts)), "it counts from the report until that code");
  assert.equal((await replayStream({ seed: 42, events, labels, accounts }, onDryOptions(dryMeko(), false))).boosts, undefined, "without learning, nothing is boosted");
});

/** A login on a device, then a ₹9,000 transfer a minute later, on one account. */
const visit = (id: string, day: number, who: (typeof accounts)[number], deviceId: string, payee: object = { payeeId: "bnk_paid", payeeIsNew: false }) => {
  const from = { accountId: who.id, deviceId, ip: `49.36.9.${day}`, geo: who.home };
  return [login(`${id}-in`, `2026-11-${String(day).padStart(2, "0")}T05:00:00.000Z`, from),
    payout(`${id}-out`, `2026-11-${String(day).padStart(2, "0")}T05:01:00.000Z`, { ...from, type: "transfer", amountMinor: 900_000, ...payee })];
};
/** A dry replay, on labels where every transfer an attacker gets through is reported as lost. */
async function dryReplay(stream: TripwireEvent[], attacks: string[], learning = true, ai?: Parameters<typeof replayStream>[2]) {
  const labelled = legit(stream, attacks).map((l) => ({ ...l, takeoverStep: l.attack && l.eventId.endsWith("-out") }));
  const record = await replayStream({ seed: 0, accounts, events: stream, labels: labelled }, onDryOptions(dryMeko(), learning), ai);
  assert.equal(record.error, undefined);
  return record;
}
const outcomes = (r: RunRecord) => r.decisions.map((d) => [d.eventId, d.action, d.outcome, d.risk]);

test("R3: a payment that went through is reported lost a day later, also when the stream ends first; one that was refused lost nothing", async () => {
  const caught = payout("p1", "2026-11-03T04:00:00.000Z", { deviceId: "dev_thief" }); // fails its code, which locks the device
  const stream = [caught, ...visit("t1", 3, other, "dev_thief"), ...visit("t2", 4, accounts[2]!, "dev_thief2")];
  const record = await dryReplay(stream, stream.map((e) => e.id));
  assert.deepEqual(record.denied.map((d) => d.eventId), ["t1-in", "t1-out"]);
  assert.deepEqual(record.cases!.map((c) => [c.closedBy, c.reason, c.closedAt]), [["p1", "stopped", caught.ts], ["t2-out", "money lost", "2026-11-05T05:01:00.000Z"]]);
});

test("ON (dry), learning: a stopped attacker's payee gets a code on the next account, long after the signals about it are forgotten (A6)", async () => {
  const mule = { payeeId: "bnk_mule", payeeIsNew: true };
  const stream = [payout("p1", "2026-11-03T05:00:00.000Z", { ...mule, deviceId: "dev_thief" }), ...visit("t2", 9, other, "dev_thief2", mule)];
  const ids = stream.map((e) => e.id);
  const [learned, plain] = [await dryReplay(stream, ids), await dryReplay(stream, ids, false)];
  assert.deepEqual(outcomes(plain), [["p1", "STEP_UP", "failed", 0.64], ["t2-out", "ALLOW", "allowed", 0.4]]);
  assert.deepEqual(outcomes(learned), [["p1", "STEP_UP", "failed", 0.64], ["t2-out", "STEP_UP", "failed", 0.94]]);
  assert.ok(learned.decisions[1]!.signalsUsed.includes("t2-out/txn.pattern-probation"));
  assert.deepEqual(learned.signals.filter((s) => s.type === "pattern_match").map((s) => [s.agent, s.ruleId]), [["txn", "txn.pattern-probation"]]);
  assert.deepEqual([learned.cases![0]!.keys, learned.cases![0]!.standing, learned.cases![0]!.provenBy], [["newDevice", "payees"], "proven", "t2-out"]);
});

test("ON (dry), learning: after a loss, the rule that saw it asks the next attacker for a code, until a customer passes one (L7)", async () => {
  // Only the new device gives the thief away, at 0.4: not enough for a code. The money leaves, and is reported a day later.
  const stream = [...visit("c1", 2, accounts[2]!, accounts[2]!.knownDevices[0]!.id), ...visit("t1", 3, acc, "dev_thief"), ...visit("t2", 9, other, "dev_thief2"),
    ...visit("c2", 13, accounts[3]!, "dev_new_phone"), ...visit("c3", 17, accounts[4]!, "dev_newer_phone")];
  const attacks = ["t1-in", "t1-out", "t2-in", "t2-out"];
  const [learned, plain] = [await dryReplay(stream, attacks), await dryReplay(stream, attacks, false)];
  const allowed = (id: string, risk: number) => [id, "ALLOW", "allowed", risk];
  assert.deepEqual(outcomes(plain), [allowed("c1-out", 0), ...["t1-out", "t2-out", "c2-out", "c3-out"].map((id) => allowed(id, 0.4))]);
  assert.deepEqual(outcomes(learned), [allowed("c1-out", 0), allowed("t1-out", 0.4), ["t2-out", "STEP_UP", "failed", 0.6], ["c2-out", "STEP_UP", "passed", 0.6], allowed("c3-out", 0.4)]);
  assert.deepEqual(learned.boosts, [{ ruleId: "device.new-device", lossId: "t1-out", at: "2026-11-04T05:01:00.000Z", undoneBy: "c2-out" }]);
  assert.deepEqual(learned.cases![0]!.waits, "its pattern counts on a sequence, and would have matched 1 event(s) on other accounts", "a login and a transfer is what c1 did too");
});

test("L6: once a pattern is retired, its old match stays out of the one extra search the decision model may ask for", async () => {
  // Regression: that search went straight to the store, so a retired pattern's match came back to the model.
  const mule = { payeeId: "bnk_mule", payeeIsNew: true };
  const stream = [payout("p1", "2026-11-03T05:00:00.000Z", { ...mule, deviceId: "dev_thief" }), ...visit("c1", 9, other, "dev_newphone", mule),
    ...visit("c2", 10, accounts[2]!, "dev_newer_phone", { payeeId: "bnk_mule", payeeIsNew: false })];
  const found = new Map<string, string[]>();
  const decider: Decider = async (input, lookup) => {
    found.set(input.event.id, (await lookup("payee:bnk_mule")).map(keyOf));
    return { signals: input.signals, calls: 1, fallback: "scripted: the rules decide" };
  };
  const learned = await dryReplay(stream, ["p1"], true, { reviewer: silentReviewer, decider });
  assert.deepEqual([learned.cases![0]!.standing, learned.cases![0]!.retiredBy], ["retired", "c1-out"]);
  assert.deepEqual(learned.signals.filter((s) => s.entities.payeeId === "bnk_mule" && s.eventId === "c1-out").map(keyOf), ["c1-out/txn.pattern-probation"],
    "the one signal on that payee in c2's last 72 hours is the match");
  assert.deepEqual(found.get("c2-out"), []);
});

test("a payout stopped at its step-up doesn't become the owner's last location (review finding 2)", async () => {
  // Regression: the owner's next login at home scored "Bangkok to Mumbai would need 3002 km/h" and got a STEP-UP.
  const mumbai = accounts.find((a) => a.home.city === "Mumbai")!;
  const home = { ip: "49.36.1.1", geo: mumbai.home, deviceId: mumbai.knownDevices[0]!.id, userAgent: mumbai.knownDevices[0]!.userAgent };
  const stream = [
    { ...home, id: "h1", ts: "2026-11-03T04:00:00.000Z", accountId: mumbai.id, kind: "login", success: true, method: "password" },
    { id: "x1", ts: "2026-11-03T05:00:00.000Z", accountId: mumbai.id, ip: "27.55.1.1", geo: { country: "TH", city: "Bangkok" }, deviceId: "dev_thief",
      userAgent: "ua", kind: "transaction", type: "payout", amountMinor: 6_000_000, currency: "INR", payeeId: "bnk_new", payeeIsNew: true, status: "approved" },
    { ...home, id: "h2", ts: "2026-11-03T06:00:00.000Z", accountId: mumbai.id, kind: "login", success: true, method: "password" },
  ] as TripwireEvent[];
  const record = await replayStream({ seed: 0, events: stream, labels: legit(stream, ["x1"]), accounts: [mumbai] });
  assert.equal(record.error, undefined);
  assert.deepEqual(record.decisions.map((d) => [d.eventId, d.action, d.outcome]), [["x1", "STEP_UP", "failed"]], "no decision on the owner's login");
  assert.deepEqual(record.findings.filter((f) => f.eventId === "h2").map((f) => f.ruleId), []);
});

test("ON (dry): a run that fails midway still runs the R8 audit, and keeps its first error (review finding 7)", async () => {
  // Regression: a search failing after the first trace turn left the failed run with no audit and a mined memory behind.
  const stand = dryMeko();
  let turns = 0;
  const failing: Mcp = { ...stand, call: async (tool, args, op) => {
    if (tool === "conversation_add_message") turns++;
    if (tool === "memory_search" && turns > 0) throw new Error("socket hang up");
    return stand.call(tool, args, op);
  } };
  const record = await replayStream({ seed: 42, events, labels, accounts }, onDryOptions(failing));
  assert.deepEqual([record.status, record.error], ["failed", "socket hang up"]);
  assert.equal(record.audit?.passed, true, JSON.stringify(record.audit));
  assert.deepEqual([...stand.memories.values()].filter((m) => m.agent_id === "tripwire:decision"), [], "nothing mined is left");
  assert.equal(record.metrics, undefined, "a failed run carries no metrics");
});

test("ON (dry): every search in the allow ledger is spelled out, and the record keeps it (review finding 10)", async () => {
  // Regression: unreviewed lines said "searches 1", and no record held those searches.
  const record = await onDry();
  const ledger = dry.conversations.get(record.conversations!.ledger)!.messages.flatMap((m) => m.output.split("\n"));
  const searched = ledger.filter((l) => l.includes("ALLOW unreviewed") && l.includes("memory_search returned"));
  assert.ok(searched.length > 0);
  for (const line of searched) {
    const eventId = line.split(" ")[1]!;
    const kept = record.retrievals!.filter((r) => r.eventId === eventId);
    assert.ok(kept.length > 0, `${eventId}: the record holds its search`);
    assert.ok(line.includes(`memory_search returned ${kept[0]!.returnedIds.length}, used ${kept[0]!.usedIds.length}`), line);
  }
  assert.ok(!ledger.some((l) => /\| searches \d/.test(l)), "no bare search counts");
});
