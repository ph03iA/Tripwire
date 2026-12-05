import assert from "node:assert/strict";
import { test } from "node:test";
import type { Label, TripwireEvent } from "../types.js";
import { templateAnalyst } from "./analyst.js";
import { caseTracker } from "./cases.js";

const client = { ip: "27.55.1.1", geo: { country: "IN", city: "Mumbai" }, deviceId: "dev_x", userAgent: "ua" };
const at = (min: number) => new Date(Date.UTC(2026, 10, 5, 10, min)).toISOString();
const failed = { ...client, id: "f1", ts: at(0), accountId: "acc_1", kind: "login", success: false, method: "password" } as TripwireEvent;
const login = { ...client, id: "l1", ts: at(1), accountId: "acc_1", kind: "login", success: true, method: "password" } as TripwireEvent;
const change = { ...client, id: "c1", ts: at(2), accountId: "acc_1", kind: "account_change", field: "email", channel: "web" } as TripwireEvent;
const payout = (id: string, accountId: string, min: number) => ({ ...client, id, ts: at(min), accountId, kind: "transaction", type: "payout",
  amountMinor: 100, currency: "INR", payeeId: "bnk_1", payeeIsNew: true, status: "approved" }) as TripwireEvent;

function tracker(takeovers: string[] = []) {
  const filed: string[] = [];
  const t = caseTracker({
    analyst: templateAnalyst,
    file: async (_account, filename) => {
      filed.push(filename);
      return `hash-${filed.length}`;
    },
    label: (id) => ({ eventId: id, scenario: "s1_cred_stuffing", attack: true, ...(takeovers.includes(id) && { takeoverStep: true }) }) as Label,
    known: { share: () => 0.5, device: () => false },
  });
  return { t, filed };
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
  await t.due(at(24 * 60 - 1));
  assert.equal(t.cases.length, 0, "not reported yet");
  await t.due(at(24 * 60));
  assert.deepEqual(t.cases.map((c) => [c.closedBy, c.reason, c.closedAt]), [["p1", "money lost", "2026-11-06T10:00:00.000Z"]]);
  await t.due();
  assert.deepEqual(t.cases.map((c) => c.closedBy), ["p1", "p3"]);
});
