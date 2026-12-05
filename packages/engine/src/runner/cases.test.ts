import assert from "node:assert/strict";
import { test } from "node:test";
import type { Label, TripwireEvent } from "../types.js";
import { templateAnalyst } from "./analyst.js";
import { type Approve, type Case, caseTracker, type FileArtifact, reviewCase, simulatedVerdict } from "./cases.js";

const client = { ip: "27.55.1.1", geo: { country: "IN", city: "Mumbai" }, deviceId: "dev_x", userAgent: "ua" };
const at = (min: number) => new Date(Date.UTC(2026, 10, 5, 10, min)).toISOString();
const failed = { ...client, id: "f1", ts: at(0), accountId: "acc_1", kind: "login", success: false, method: "password" } as TripwireEvent;
const login = { ...client, id: "l1", ts: at(1), accountId: "acc_1", kind: "login", success: true, method: "password" } as TripwireEvent;
const change = { ...client, id: "c1", ts: at(2), accountId: "acc_1", kind: "account_change", field: "email", channel: "web" } as TripwireEvent;
const payout = (id: string, accountId: string, min: number) => ({ ...client, id, ts: at(min), accountId, kind: "transaction", type: "payout",
  amountMinor: 100, currency: "INR", payeeId: "bnk_1", payeeIsNew: true, status: "approved" }) as TripwireEvent;
const DAY = 24 * 60;

function tracker(takeovers: string[] = [], share = 0.5) {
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
    label: (id) => ({ eventId: id, scenario: "s1_cred_stuffing", attack: true, ...(takeovers.includes(id) && { takeoverStep: true }) }) as Label,
    known: { share: () => share, device: () => false },
  });
  return { t, filed, approved, searched, returned, deps: { approve, file } };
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
  const { t } = tracker(["p1", "p2", "p3"]);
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

test("L3: a simulated day after a case closes, a confirmed attack's pattern is approved and promoted, with a new draft; at the stream's end a draft waits", async () => {
  const { t, filed, approved } = tracker();
  await t.settled(login, { stored: true, stopped: true });
  await t.due(at(DAY));
  assert.equal(t.cases[0]!.status, "draft", "not a day yet");
  await t.due(at(DAY + 1));
  const k = t.cases[0]!;
  assert.equal(k.status, "approved");
  assert.deepEqual(k.review, { at: at(DAY + 1), by: "simulated analyst", reason: "a confirmed attack, and it would have matched no legit login",
    memoryId: "mem-1", approvalConversation: "approval-acc_1" });
  assert.deepEqual(filed, ["case-acc_1-draft.json", "case-acc_1-report.md", "case-acc_1-draft.json"]);
  assert.deepEqual(k.versions.draft, ["hash-1", "hash-3"]);
  const { text } = approved[0]!;
  assert.match(text, /^\[pattern\] Approved attack pattern from case acc_1, closed at 2026-11-05T10:01:00.000Z \(stopped\): /);
  assert.deepEqual(JSON.parse(text.slice(text.lastIndexOf("Pattern: ") + "Pattern: ".length)), { keys: ["newDevice"], indicators: { newDevice: true } });

  await t.settled(payout("p9", "acc_9", DAY + 5), { stored: true, stopped: true });
  await t.due();
  assert.equal(t.cases[1]!.status, "draft", "no simulated time passes after the stream ends");
  assert.equal(approved.length, 1);
});

test("the simulated analyst rejects a draft that isn't a confirmed attack, or that would have matched a legit login", () => {
  const k = { closedBy: "e1", wouldHaveMatched: ["m1", "m2"] } as Case;
  const attacks = (...ids: string[]) => (id: string) => ({ eventId: id, attack: ids.includes(id) }) as Label;
  assert.deepEqual(simulatedVerdict(k, attacks("m1", "m2")), { approve: false, reason: "not a confirmed attack" });
  assert.deepEqual(simulatedVerdict(k, attacks("e1", "m1")), { approve: false, reason: "it would have matched 1 legit login(s): m2" });
  assert.equal(simulatedVerdict(k, attacks("e1", "m1", "m2")).approve, true);
});

test("A6: only a successful login on a rare browser string searches for patterns, and one this run didn't approve never counts", async () => {
  const common = tracker();
  assert.equal(await common.t.recall(login), undefined);
  assert.deepEqual(common.searched, [], "a common browser string");
  const rare = tracker([], 0.001);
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
