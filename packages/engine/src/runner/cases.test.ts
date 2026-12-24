import assert from "node:assert/strict";
import { test } from "node:test";
import type { RiskSignal, TripwireEvent } from "../types.js";
import { templateAnalyst } from "./analyst.js";
import { type Approve, caseTracker, type FileArtifact, reviewCase } from "./cases.js";

const client = { ip: "27.55.1.1", geo: { country: "IN", city: "Mumbai" }, deviceId: "dev_x", userAgent: "ua" };
const at = (min: number) => new Date(Date.UTC(2026, 10, 5, 10, min)).toISOString();
const failed = { ...client, id: "f1", ts: at(0), accountId: "acc_1", kind: "login", success: false, method: "password" } as TripwireEvent;
const login = { ...client, id: "l1", ts: at(1), accountId: "acc_1", kind: "login", success: true, method: "password" } as TripwireEvent;
const change = { ...client, id: "c1", ts: at(2), accountId: "acc_1", kind: "account_change", field: "email", channel: "web" } as TripwireEvent;
const payout = (id: string, accountId: string, min: number) => ({ ...client, id, ts: at(min), accountId, kind: "transaction", type: "payout",
  amountMinor: 100, currency: "INR", payeeId: "bnk_1", payeeIsNew: true, status: "approved" }) as TripwireEvent;
const DAY = 24 * 60;

/** A tracker on made-up outcomes: whether each event's code was passed, and the payments reported lost. */
function tracker({ codes = {}, lost = [], share = 0.5 }: { codes?: Record<string, boolean>; lost?: string[]; share?: number } = {}) {
  const filed: string[] = [];
  const approved: { accountId: string; text: string }[] = [];
  const searched: string[] = [];
  const returned: string[] = []; // the memory IDs every pattern search returns
  const file: FileArtifact = async (_account, filename) => {
    filed.push(filename);
    return `hash-${filed.length}`;
  };
  const approve: Approve = async (accountId, text) => {
    approved.push({ accountId, text });
    return { memoryId: `mem-${approved.length}`, approvalConversation: `approval-${accountId}` };
  };
  const t = caseTracker({
    analyst: templateAnalyst,
    file,
    approve,
    search: async (e, query) => {
      searched.push(e.id);
      return { eventId: e.id, agent: "tripwire:device", tool: "knowledgebase_search", datapack: "p", conversationId: "", query, returnedIds: [...returned], usedIds: [] };
    },
    code: (id) => codes[id],
    reportsLoss: (e) => lost.includes(e.id),
    known: { share: () => share, device: () => false },
  });
  return { t, filed, approved, searched, returned, codes, deps: { approve, file } };
}

test("a stop on a failed login closes no case; a failed code at the door closes one, with the refused event last in it", async () => {
  const { t, filed } = tracker();
  await t.settled(failed, { stored: true, stopped: true });
  await t.settled(login, { stored: true, stopped: false });
  await t.settled(change, { stored: false, stopped: true });
  assert.deepEqual(t.cases.map((c) => [c.closedBy, c.reason, c.indicators.sequence]), [["c1", "stopped", ["failed login", "login", "email change"]]]);
  assert.deepEqual(t.cases[0]!.versions, { draft: ["hash-1"], report: ["hash-2"] });
  assert.deepEqual(filed, ["case-acc_1-draft.json", "case-acc_1-report.md"]);
  await t.settled({ ...change, id: "c2", ts: at(3) }, { stored: true, stopped: true });
  assert.equal(t.cases.length, 1, "one case per account");
});

test("money that left is reported a simulated day later, or at the end of the stream; a refused payment lost nothing", async () => {
  const { t } = tracker({ lost: ["p1", "p2", "p3"] });
  await t.settled(payout("p1", "acc_1", 0), { stored: true, stopped: false });
  await t.settled(payout("p2", "acc_2", 5), { stored: false, stopped: false }); // refused by a device lock, so it never went through
  await t.settled(payout("p3", "acc_3", 10), { stored: true, stopped: false });
  await t.due(at(DAY - 1));
  assert.equal(t.cases.length, 0, "not reported yet");
  await t.due(at(DAY));
  assert.deepEqual(t.cases.map((c) => [c.closedBy, c.reason, c.closedAt]), [["p1", "money lost", "2026-11-06T10:00:00.000Z"]]);
  await t.due();
  assert.deepEqual(t.cases.map((c) => c.closedBy), ["p1", "p3"]);
});

test("L3: a failed code or a reported loss confirms a case, so Tripwire approves its pattern at once, on probation", async () => {
  const { t, filed, approved } = tracker({ codes: { l1: false }, lost: ["p2"] });
  await t.settled(login, { stored: true, stopped: true });
  const k = t.cases[0]!;
  assert.deepEqual([k.status, k.standing, k.waits], ["approved", "probation", undefined]);
  assert.deepEqual(k.review, { at: at(1), by: "Tripwire", reason: "from evidence: code failed at l1", memoryId: "mem-1", approvalConversation: "approval-acc_1" });
  assert.deepEqual(filed, ["case-acc_1-draft.json", "case-acc_1-report.md", "case-acc_1-draft.json"]);
  assert.deepEqual(k.versions.draft, ["hash-1", "hash-3"]);
  const { text } = approved[0]!;
  assert.match(text, /^\[pattern\] Approved attack pattern from case acc_1, closed at 2026-11-05T10:01:00.000Z \(stopped\): /);
  assert.deepEqual(JSON.parse(text.slice(text.lastIndexOf("Pattern: ") + "Pattern: ".length)), { keys: ["newDevice"], indicators: { newDevice: true } });

  await t.settled(payout("p2", "acc_2", 5), { stored: true, stopped: false });
  await t.due();
  assert.deepEqual([t.cases[1]!.status, t.cases[1]!.review!.at, t.cases[1]!.review!.reason], ["approved", at(DAY + 5), "from evidence: loss reported for p2"]);
});

test("L3: a BLOCK confirms nothing, so its draft waits for a person, whose approval needs no probation", async () => {
  const { t, approved, deps } = tracker();
  await t.settled(login, { stored: true, stopped: true });
  await t.due(at(2 * DAY));
  const k = t.cases[0]!;
  assert.deepEqual([k.status, k.waits, k.standing, approved.length], ["draft", "it closed on a BLOCK, which gets no answer back, so nothing confirms it was an attack", undefined, 0]);
  await reviewCase(k, { approve: true, at: at(5), by: "person" }, deps);
  assert.deepEqual([k.status, k.waits, k.standing], ["approved", undefined, "proven"]);
});

test("R2, L3: the recovery code of a blocked device settles its case: a failed one approves the pattern on probation, a passed one rejects the draft", async () => {
  const { t, filed, approved, codes } = tracker();
  await t.settled(login, { stored: true, stopped: true });
  codes["r1"] = false;
  await t.recovered("l1", { ...login, id: "r1", ts: at(9) });
  const [k] = t.cases;
  assert.deepEqual([k!.status, k!.standing, k!.waits, k!.review!.at, k!.review!.by, k!.review!.reason],
    ["approved", "probation", undefined, at(9), "Tripwire", "from evidence: recovery code failed at r1"]);
  assert.deepEqual([approved.length, k!.versions.draft.length], [1, 2]);

  await t.settled(payout("p2", "acc_2", 10), { stored: true, stopped: true });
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
  await t.settled(loginOn("l9", "acc_9", 0), { stored: true, stopped: false });
  await t.settled({ ...loginOn("c9", "acc_9", 0), kind: "account_change", field: "email", channel: "web" } as unknown as TripwireEvent, { stored: true, stopped: false });
  await t.settled(login, { stored: true, stopped: true });
  const k = t.cases[0]!;
  assert.deepEqual([k.keys, k.wouldHaveMatched], [["browser", "newDevice"], ["l9"]]);
  assert.deepEqual([k.status, k.waits, approved.length], ["draft", "its pattern would have matched l9, whose owner passed a code", 0]);
});

test("L6: a match whose code fails proves the pattern; one its owner passes retires it, and neither it nor its signal counts again", async () => {
  const { t, filed, returned, codes } = tracker({ codes: { l1: false }, share: 0.001 });
  await t.settled(login, { stored: true, stopped: true });
  returned.push("mem-1");
  const k = t.cases[0]!;
  const match = async (id: string, min: number, passed: boolean) => {
    const e = loginOn(id, `acc_${id}`, min);
    const found = await t.recall(e);
    codes[id] = passed;
    await t.settled(e, { stored: true, stopped: false });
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

test("L3: a failed recovery code doesn't approve a pattern that would have matched an owner's login", async () => {
  const { t, approved } = tracker({ codes: { c9: true, r1: false }, share: 0.001 });
  await t.settled(loginOn("l9", "acc_9", 0), { stored: true, stopped: false });
  await t.settled({ ...loginOn("c9", "acc_9", 0), kind: "account_change", field: "email", channel: "web" } as unknown as TripwireEvent, { stored: true, stopped: false });
  await t.settled(login, { stored: true, stopped: true });
  await t.recovered("l1", { ...login, id: "r1", ts: at(9) });
  const k = t.cases[0]!;
  assert.deepEqual([k.status, k.waits, approved.length, k.versions.draft.length], ["draft", "its pattern would have matched l9, whose owner passed a code", 0, 2]);
});

test("L6: a proven pattern blocks, so the blocked owner's recovery code is what retires it", async () => {
  const { t, returned, codes, deps } = tracker({ share: 0.001 });
  await t.settled(login, { stored: true, stopped: true });
  const k = t.cases[0]!;
  await reviewCase(k, { approve: true, at: at(5), by: "person" }, deps);
  returned.push("mem-1");
  const blocked = loginOn("m1", "acc_m1", 10);
  assert.equal((await t.recall(blocked))?.ruleId, "device.pattern-match");
  await t.settled(blocked, { stored: true, stopped: true });
  assert.equal(k.standing, "proven", "a BLOCK answers nothing");
  codes["r1"] = true;
  await t.recovered("m1", loginOn("r1", "acc_m1", 20, blocked.kind === "login" ? blocked.deviceId : ""));
  assert.deepEqual([k.standing, k.retiredBy, t.cases[1]!.status], ["retired", "m1", "rejected"]);
});

test("A6: only a successful login on a rare browser string searches for patterns, and one this run didn't approve never counts", async () => {
  const common = tracker();
  assert.equal(await common.t.recall(login), undefined);
  assert.deepEqual(common.searched, [], "a common browser string");
  const rare = tracker({ share: 0.001 });
  assert.equal(await rare.t.recall(failed), undefined);
  assert.equal(await rare.t.recall(change), undefined);
  assert.deepEqual(rare.searched, [], "a failed login, and an event that isn't a login");
  rare.returned.push("mem-not-this-run");
  assert.equal(await rare.t.recall(login), undefined);
  assert.deepEqual(rare.searched, ["l1"]);
});

test("L4: rejecting only marks the draft, with a new version; a case is reviewed once", async () => {
  const { t, filed, approved, deps } = tracker();
  await t.settled(login, { stored: true, stopped: true });
  const k = t.cases[0]!;
  assert.equal(await reviewCase(k, { approve: false, at: at(5), by: "person" }, deps), true);
  assert.deepEqual([k.status, k.review, approved.length, filed.length], ["rejected", { at: at(5), by: "person" }, 0, 3]);
  assert.equal(await reviewCase(k, { approve: true, at: at(6), by: "person" }, deps), false);
  assert.deepEqual([k.status, approved.length, filed.length], ["rejected", 0, 3]);
});
