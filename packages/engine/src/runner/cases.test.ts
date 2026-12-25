import assert from "node:assert/strict";
import { test } from "node:test";
import { hasClient } from "../agents/types.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import { templateAnalyst } from "./analyst.js";
import { type Approve, type Case, caseTracker, type FileArtifact, reviewCase } from "./cases.js";
import type { LogLine } from "./journal.js";

const client = { ip: "27.55.1.1", geo: { country: "IN", city: "Mumbai" }, deviceId: "dev_x", userAgent: "ua" };
const at = (min: number) => new Date(Date.UTC(2026, 10, 5, 10, min)).toISOString();
const failed = { ...client, id: "f1", ts: at(0), accountId: "acc_1", kind: "login", success: false, method: "password" } as TripwireEvent;
const login = { ...client, id: "l1", ts: at(1), accountId: "acc_1", kind: "login", success: true, method: "password" } as TripwireEvent;
const change = { ...client, id: "c1", ts: at(2), accountId: "acc_1", kind: "account_change", field: "email", channel: "web" } as TripwireEvent;
const payout = (id: string, accountId: string, min: number) => ({ ...client, id, ts: at(min), accountId, kind: "transaction", type: "payout",
  amountMinor: 100, currency: "INR", payeeId: "bnk_1", payeeIsNew: true, status: "approved" }) as TripwireEvent;
const DAY = 24 * 60;

/** An event the agents saw: it went through, or it was stopped. */
type Tracker = ReturnType<typeof tracker>["t"];
const through = async (t: Tracker, e: TripwireEvent) => (t.stored(e), t.settled(e, false));
const stopped = async (t: Tracker, e: TripwireEvent) => (t.stored(e), t.settled(e, true));

/** A tracker on made-up answers to each event's code, over the events and cases the engine would keep for it. */
function tracker({ codes = {}, share = 0.5 }: { codes?: Record<string, boolean>; share?: number } = {}) {
  const filed: string[] = [];
  const approved: { accountId: string; text: string }[] = [];
  const searched: string[] = []; // each pattern search: its event, the agent, and the quoted value it asked for
  const returned: string[] = []; // the memory IDs every pattern search returns
  const missed: string[][] = []; // each reported loss, then its account's events in the hour up to it
  const logged: LogLine[] = [];
  const file: FileArtifact = async (_account, filename) => {
    filed.push(filename);
    return `hash-${filed.length}`;
  };
  const approve: Approve = async (accountId, text) => {
    approved.push({ accountId, text });
    return { memoryId: `mem-${approved.length}`, approvalConversation: `approval-${accountId}` };
  };
  const [seen, cases]: [TripwireEvent[], Map<string, Case>] = [[], new Map()];
  const tracked = caseTracker({
    analyst: templateAnalyst,
    file,
    approve,
    search: async (agent, e, query) => {
      searched.push(`${e.id} ${agent} ${query.match(/"(.*)"/)![1]}`);
      return { eventId: e.id, agent: `tripwire:${agent}`, tool: "knowledgebase_search", datapack: "p", conversationId: "", query, returnedIds: [...returned], usedIds: [] };
    },
    code: (id) => codes[id],
    verified: (accountId, deviceId) => seen.some((e) => e.accountId === accountId && hasClient(e) && e.deviceId === deviceId && codes[e.id] === true),
    missed: async (e, events) => void missed.push([e.id, ...events.map((x) => x.id)]),
    past: { events: async (ids) => seen.filter((e) => ids.includes(e.id)), nearby: async () => seen, upTo: async () => seen },
    known: { share: (userAgent) => (userAgent === "common" ? 0.5 : share), device: () => false },
    cases,
    matches: new Map(),
    log: async (line) => void logged.push(line),
  });
  const t = { ...tracked, stored: (e: TripwireEvent) => void seen.push(e), get cases() { return [...cases.values()]; } };
  return { t, filed, approved, searched, returned, missed, logged, codes, deps: { approve, file } };
}

test("a stop on a failed login closes no case; a failed code at the door closes one, with the refused event last in it", async () => {
  const { t, filed } = tracker();
  await stopped(t, failed);
  await through(t, login);
  await t.settled(change, true);
  assert.deepEqual(t.cases.map((c) => [c.closedBy, c.reason, c.indicators.sequence]), [["c1", "stopped", ["failed login", "login", "email change"]]]);
  assert.deepEqual(t.cases[0]!.versions, { draft: ["hash-1"], report: ["hash-2"] });
  assert.deepEqual(filed, ["case-acc_1-draft.json", "case-acc_1-report.md"]);
  await stopped(t, { ...change, id: "c2", ts: at(3) });
  assert.equal(t.cases.length, 1, "one case per account");
});

test("a payment that went through closes a case when the customer reports it lost", async () => {
  const { t } = tracker();
  const paid = payout("p1", "acc_1", 0);
  await through(t, paid);
  await t.settled(payout("p2", "acc_2", 5), false); // refused by a device lock, so it never went through and isn't on record
  assert.equal(t.cases.length, 0, "not reported yet");
  await t.lost(paid, at(DAY));
  assert.deepEqual(t.cases.map((c) => [c.closedBy, c.reason, c.closedAt]), [["p1", "money lost", at(DAY)]]);
});

test("L3: a failed code or a reported loss confirms a case, so Tripwire approves its pattern at once, on probation", async () => {
  const { t, filed, approved } = tracker({ codes: { l1: false } });
  await stopped(t, login);
  const k = t.cases[0]!;
  assert.deepEqual([k.status, k.standing, k.waits], ["approved", "probation", undefined]);
  assert.deepEqual(k.review, { at: at(1), by: "Tripwire", reason: "from evidence: code failed at l1", memoryId: "mem-1", approvalConversation: "approval-acc_1" });
  assert.deepEqual(filed, ["case-acc_1-draft.json", "case-acc_1-report.md", "case-acc_1-draft.json"]);
  assert.deepEqual(k.versions.draft, ["hash-1", "hash-3"]);
  const { text } = approved[0]!;
  assert.match(text, /^\[pattern\] Approved attack pattern from case acc_1, closed at 2026-11-05T10:01:00.000Z \(stopped\): /);
  assert.deepEqual(JSON.parse(text.slice(text.lastIndexOf("Pattern: ") + "Pattern: ".length)), { keys: ["newDevice"], indicators: { newDevice: true } });

  await through(t, payout("p2", "acc_2", 5));
  await t.lost(payout("p2", "acc_2", 5), at(DAY + 5));
  assert.deepEqual([t.cases[1]!.status, t.cases[1]!.review!.at, t.cases[1]!.review!.reason], ["approved", at(DAY + 5), "from evidence: loss reported for p2"]);
});

test("L3: a BLOCK confirms nothing, so its draft waits for a person, whose approval needs no probation", async () => {
  const { t, approved, deps } = tracker();
  await stopped(t, login);
  const k = t.cases[0]!;
  assert.deepEqual([k.status, k.waits, k.standing, approved.length], ["draft", "it closed on a BLOCK, which gets no answer back, so nothing confirms it was an attack", undefined, 0]);
  await reviewCase(k, { approve: true, at: at(5), by: "person" }, deps);
  assert.deepEqual([k.status, k.waits, k.standing], ["approved", undefined, "proven"]);
});

test("L3, L6: a pattern that would have matched other accounts starts on probation, a person's approval included", async () => {
  const { t, deps } = tracker({ share: 0.001 });
  await through(t, loginOn("l9", "acc_9", 0));
  await stopped(t, login);
  const k = t.cases[0]!;
  await reviewCase(k, { approve: true, at: at(5), by: "person" }, deps);
  assert.deepEqual([k.wouldHaveMatched, k.status, k.standing], [["l9"], "approved", "probation"], "l9 may be a customer, so the pattern earns its BLOCK first");
});

test("R2, L3: the recovery code of a blocked device settles its case: a failed one approves the pattern on probation, a passed one rejects the draft", async () => {
  const { t, filed, approved, codes } = tracker();
  await stopped(t, login);
  codes["r1"] = false;
  await t.recovered("l1", { ...login, id: "r1", ts: at(9) });
  const [k] = t.cases;
  assert.deepEqual([k!.status, k!.standing, k!.waits, k!.review!.at, k!.review!.by, k!.review!.reason],
    ["approved", "probation", undefined, at(9), "Tripwire", "from evidence: recovery code failed at r1"]);
  assert.deepEqual([approved.length, k!.versions.draft.length], [1, 2]);

  await stopped(t, payout("p2", "acc_2", 10));
  codes["r2"] = true;
  await t.recovered("p2", payout("r2", "acc_2", 15));
  const mistake = t.cases[1]!;
  assert.deepEqual([mistake.status, mistake.standing, mistake.waits, mistake.review!.by, mistake.review!.reason],
    ["rejected", undefined, undefined, "Tripwire", "the owner passed a recovery code at r2, so the block was a mistake"]);
  assert.deepEqual([approved.length, filed.at(-1)], [1, "case-acc_2-draft.json"], "nothing is promoted, and the draft's new version says so");

  await t.recovered("no-case", { ...login, id: "r1" });
  assert.equal(t.cases.length, 2, "a BLOCK that closed no case leaves nothing to settle");
});

/** A successful login on a device and browser of its own. */
const loginOn = (id: string, accountId: string, min: number, deviceId = `dev_${accountId}`) => ({ ...login, id, accountId, ts: at(min), deviceId }) as TripwireEvent;

test("L3: a pattern that would have matched a login whose owner passed a code isn't approved, whatever confirms the case", async () => {
  const { t, approved } = tracker({ codes: { c9: true, l1: false }, share: 0.001 });
  await through(t, loginOn("l9", "acc_9", 0));
  await through(t, { ...loginOn("c9", "acc_9", 0), kind: "account_change", field: "email", channel: "web" } as unknown as TripwireEvent);
  await stopped(t, login);
  const k = t.cases[0]!;
  assert.deepEqual([k.keys, k.wouldHaveMatched], [["browser", "newDevice"], ["l9"]]);
  assert.deepEqual([k.status, k.waits, approved.length], ["draft", "its pattern would have matched l9, whose owner passed a code", 0]);
});

test("L6: a match whose code fails proves the pattern; one its owner passes retires it, and neither it nor its signal counts again", async () => {
  const { t, filed, returned, codes } = tracker({ codes: { l1: false }, share: 0.001 });
  await stopped(t, login);
  returned.push("mem-1");
  const k = t.cases[0]!;
  const match = async (id: string, min: number, passed: boolean) => {
    const e = loginOn(id, `acc_${id}`, min);
    const found = await t.recall(e);
    codes[id] = passed;
    await through(t, e);
    return found?.ruleId;
  };
  assert.equal(await match("m1", 10, false), "device.pattern-probation");
  assert.deepEqual([k.standing, k.provenBy, k.versions.draft.length], ["proven", "m1", 3]);
  assert.equal(await match("m2", 20, false), "device.pattern-match");
  assert.deepEqual([k.provenBy, k.versions.draft.length], ["m1", 3], "proven once");
  const signal = { type: "pattern_match", eventId: "m3" } as RiskSignal;
  assert.equal(t.counts(signal), true);
  assert.equal(await match("m3", 30, true), "device.pattern-match");
  assert.deepEqual([k.standing, k.provenBy, k.retiredBy, t.counts(signal)], ["retired", "m1", "m3", false]);
  assert.equal(filed.at(-1), "case-acc_1-draft.json");
  assert.equal(await match("m4", 40, false), undefined, "a retired pattern matches nothing");
});

const asha = { by: "asha", at: at(50), reason: "called the customer" };

test("P5: whatever changes a pattern is in the log, with who did it and why, Tripwire's own work included", async () => {
  const { t, returned, codes, logged } = tracker({ codes: { l1: false }, share: 0.001 });
  await stopped(t, login);
  returned.push("mem-1");
  for (const [id, passed] of [["m1", false], ["m2", false], ["m3", true]] as const) {
    const e = loginOn(id, `acc_${id}`, 10);
    await t.recall(e);
    codes[id] = passed;
    await through(t, e);
  }
  await stopped(t, payout("p2", "acc_2", 30));
  codes["r2"] = true;
  await t.recovered("p2", payout("r2", "acc_2", 35));
  const by = "Tripwire";
  assert.deepEqual(logged, [
    { by, did: "approved", accountId: "acc_1", eventId: "l1", reason: "from evidence: code failed at l1" },
    { by, did: "proved", accountId: "acc_1", eventId: "m1", reason: "the code at m1 was failed" },
    { by, did: "retired", accountId: "acc_1", eventId: "m3", reason: "the code at m3 was passed" },
    { by, did: "rejected", accountId: "acc_2", eventId: "p2", reason: "the owner passed a recovery code at r2, so the block was a mistake" },
  ]);
});

test("P5: a person reviews a waiting draft once, and takes a pattern out of use for good", async () => {
  const { t, returned, codes, logged } = tracker({ share: 0.001 });
  assert.deepEqual([await t.review("acc_1", { ...asha, approve: true }), await t.retire("acc_1", asha)], [false, false], "there's no case");
  await stopped(t, login);
  const k = t.cases[0]!;
  assert.equal(await t.retire("acc_1", asha), false, "a draft isn't in use yet");
  assert.equal(await t.review("acc_1", { ...asha, approve: true }), true);
  assert.deepEqual([k.status, k.standing, k.review!.by, k.review!.reason], ["approved", "proven", "asha", asha.reason]);
  assert.equal(await t.review("acc_1", { ...asha, approve: false }), false, "reviewed already");

  returned.push("mem-1");
  const waiting = loginOn("m1", "acc_m1", 10);
  assert.ok(await t.recall(waiting));
  k.standing = "probation";
  assert.equal(await t.retire("acc_1", { ...asha, reason: "too broad" }), true);
  assert.equal(await t.retire("acc_1", asha), false, "retired already");
  codes["m1"] = false;
  await through(t, waiting);
  assert.deepEqual([k.standing, k.provenBy, k.retiredBy], ["retired", undefined, undefined], "a code that fails later doesn't bring it back");
  assert.equal(await t.recall(loginOn("m2", "acc_m2", 20)), undefined);
  assert.deepEqual(logged.map((l) => [l.by, l.did, l.accountId, l.eventId, l.reason]),
    [["asha", "approved", "acc_1", "l1", asha.reason], ["asha", "retired", "acc_1", "l1", "too broad"]]);
});

test("P5: a customer who failed their code and passes the one a reviewer gives them retires the pattern it approved", async () => {
  const { t, codes, logged } = tracker({ codes: { l1: false }, share: 0.001 });
  await stopped(t, login);
  const k = t.cases[0]!;
  codes["r1"] = false;
  await t.recovered("l1", { ...login, id: "r1", ts: at(9) });
  assert.equal(k.standing, "probation", "failed again");
  codes["r2"] = true;
  await t.recovered("l1", { ...login, id: "r2", ts: at(12) });
  await t.recovered("l1", { ...login, id: "r2", ts: at(12) });
  assert.deepEqual([k.status, k.standing, k.retiredBy], ["approved", "retired", "l1"]);
  assert.deepEqual(logged.map((l) => [l.did, l.reason]),
    [["approved", "from evidence: code failed at l1"], ["retired", "the owner passed a recovery code at r2, so the stop was a mistake"]]);
});

test("L3: a failed recovery code doesn't approve a pattern that would have matched an owner's login", async () => {
  const { t, approved } = tracker({ codes: { c9: true, r1: false }, share: 0.001 });
  await through(t, loginOn("l9", "acc_9", 0));
  await through(t, { ...loginOn("c9", "acc_9", 0), kind: "account_change", field: "email", channel: "web" } as unknown as TripwireEvent);
  await stopped(t, login);
  await t.recovered("l1", { ...login, id: "r1", ts: at(9) });
  const k = t.cases[0]!;
  assert.deepEqual([k.status, k.waits, approved.length, k.versions.draft.length], ["draft", "its pattern would have matched l9, whose owner passed a code", 0, 2]);
});

test("L6: a proven pattern blocks, so the blocked owner's recovery code is what retires it", async () => {
  const { t, returned, codes, deps } = tracker({ share: 0.001 });
  await stopped(t, login);
  const k = t.cases[0]!;
  await reviewCase(k, { approve: true, at: at(5), by: "person" }, deps);
  returned.push("mem-1");
  const blocked = loginOn("m1", "acc_m1", 10);
  assert.equal((await t.recall(blocked))?.ruleId, "device.pattern-match");
  await stopped(t, blocked);
  assert.equal(k.standing, "proven", "a BLOCK answers nothing");
  codes["r1"] = true;
  await t.recovered("m1", loginOn("r1", "acc_m1", 20, blocked.kind === "login" ? blocked.deviceId : ""));
  assert.deepEqual([k.standing, k.retiredBy, t.cases[1]!.status], ["retired", "m1", "rejected"]);
});

test("A6: an agent searches only while the run holds a pattern the event could match, and one the run didn't approve never counts", async () => {
  const { t, searched, returned } = tracker({ codes: { l1: false }, share: 0.001 });
  const next = loginOn("l2", "acc_2", 5);
  assert.equal(await t.recall(next), undefined);
  await stopped(t, login); // approves a pattern on the browser and the new device
  const others = [{ ...next, success: false }, { ...next, userAgent: "common" }, { ...change, accountId: "acc_3" }, payout("p1", "acc_4", 6)] as TripwireEvent[];
  for (const e of others) assert.equal(await t.recall(e), undefined);
  assert.deepEqual(searched, [], "nothing approved yet; then a failed login, a common browser, and events no approved pattern could match");
  returned.push("mem-not-this-run");
  assert.equal(await t.recall(next), undefined);
  assert.deepEqual(searched, ["l2 device ua"]);
});

test("A6: the txn agent matches a payment to a pattern's new payee, whatever device it comes from", async () => {
  const { t, searched, returned, codes } = tracker({ codes: { p1: false } });
  await stopped(t, payout("p1", "acc_1", 0));
  assert.deepEqual([t.cases[0]!.keys, t.cases[0]!.status], [["newDevice", "payees"], "approved"]);
  returned.push("mem-1");
  const other = { ...payout("p2", "acc_2", 5), payeeId: "bnk_2" } as TripwireEvent;
  const known = { ...payout("p3", "acc_3", 6), payeeIsNew: false } as TripwireEvent;
  assert.deepEqual([await t.recall(other), await t.recall(known)], [undefined, undefined]);
  const e = { ...payout("p4", "acc_4", 7), deviceId: "dev_other", userAgent: "another" } as TripwireEvent;
  const match = await t.recall(e);
  assert.deepEqual([match?.agent, match?.ruleId, match?.type, match?.score], ["txn", "txn.pattern-probation", "pattern_match", 0.9]);
  assert.deepEqual(searched, ["p2 txn bnk_2", "p4 txn bnk_1"], "no search for a payee the account had paid before");
  codes["p4"] = false;
  await stopped(t, e);
  assert.deepEqual([t.cases[0]!.standing, t.cases[0]!.provenBy], ["proven", "p4"]);
});

/** A login, then an email change on the same device: a case of nothing but its sequence. */
const loginThenChange = (accountId: string, min: number): [TripwireEvent, TripwireEvent] =>
  [loginOn(`${accountId}-in`, accountId, min), { ...change, id: `${accountId}-change`, accountId, ts: at(min + 1), deviceId: `dev_${accountId}` } as TripwireEvent];

test("A6: the agent that owns a payment or credential change matches it when it completes a pattern's sequence", async () => {
  const { t, searched, returned } = tracker({ codes: { "acc_1-change": false } });
  const [first, closing] = loginThenChange("acc_1", 0);
  await through(t, first);
  await stopped(t, closing);
  assert.deepEqual([t.cases[0]!.keys, t.cases[0]!.indicators.sequence, t.cases[0]!.status], [["sequence"], ["login", "email change"], "approved"]);
  returned.push("mem-1");
  const [again, last] = loginThenChange("acc_2", 10);
  await through(t, again);
  assert.equal(await t.recall({ ...last, id: "phone", field: "phone" } as TripwireEvent), undefined);
  assert.equal(await t.recall({ ...last, id: "alone", accountId: "acc_3" } as TripwireEvent), undefined);
  assert.deepEqual([(await t.recall(last))?.agent, (await t.recall(last))?.ruleId], ["support", "support.pattern-probation"]);
  assert.deepEqual([...new Set(searched)], ["alone support email change", "acc_2-change support email change"], "a phone change can't be the last step");
});

test("L3: evidence never approves a sequence other accounts already followed: customers do that too", async () => {
  const { t, approved, deps } = tracker({ codes: { "acc_1-change": false } });
  for (const [accountId, min] of [["acc_2", 0], ["acc_1", 5]] as const) {
    const [first, last] = loginThenChange(accountId, min);
    await through(t, first);
    await (accountId === "acc_1" ? stopped : through)(t, last);
  }
  const k = t.cases[0]!;
  assert.deepEqual([k.keys, k.wouldHaveMatched, k.status, approved.length], [["sequence"], ["acc_2-change"], "draft", 0]);
  assert.equal(k.waits, "its pattern counts on a sequence, and would have matched 1 event(s) on other accounts");
  await reviewCase(k, { approve: true, at: at(9), by: "person" }, deps);
  assert.equal(k.standing, "probation", "a person can still approve it, to be tried first");
});

test("L7: every reported loss is passed on with its account's events in the hour up to it, whether or not the account has a case", async () => {
  const { t, missed } = tracker();
  const paid = [payout("p1", "acc_1", 5), payout("p2", "acc_1", 90)];
  for (const e of [login, loginOn("elsewhere", "acc_2", 2), ...paid]) await through(t, e);
  for (const e of paid) await t.lost(e, at(2 * DAY));
  assert.deepEqual(missed, [["p1", "l1", "p1"], ["p2", "p2"]]);
  assert.equal(t.cases.length, 1);
});

test("L4: rejecting only marks the draft, with a new version; a case is reviewed once", async () => {
  const { t, filed, approved, deps } = tracker();
  await stopped(t, login);
  const k = t.cases[0]!;
  assert.equal(await reviewCase(k, { approve: false, at: at(5), by: "person" }, deps), true);
  assert.deepEqual([k.status, k.review, approved.length, filed.length], ["rejected", { at: at(5), by: "person" }, 0, 3]);
  assert.equal(await reviewCase(k, { approve: true, at: at(6), by: "person" }, deps), false);
  assert.deepEqual([k.status, approved.length, filed.length], ["rejected", 0, 3]);
});
