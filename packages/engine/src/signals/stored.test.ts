import assert from "node:assert/strict";
import { test } from "node:test";
import { openJournal } from "../runner/journal.js";
import { openDb } from "../store/db.js";
import type { RiskSignal, TripwireEvent } from "../types.js";
import { isRelevant } from "./local.js";
import { storedSignals } from "./stored.js";

const at = (hours: number) => new Date(Date.UTC(2026, 10, 3) + hours * 3_600_000).toISOString();
const signal = (eventId: string, hours: number, more: Partial<RiskSignal> = {}): RiskSignal => ({ agent: "device", ruleId: "device.new-device", type: "new_device", score: 0.4,
  accountId: "acc_other", eventId, eventKind: "login", ts: at(hours), entities: { deviceId: "dev_other", ip: "2.2.2.2" }, evidence: "", ...more });
const payment = { id: "p1", ts: at(100), accountId: "acc_1", ip: "1.1.1.1", deviceId: "dev_1", userAgent: "ua", geo: { country: "IN", city: "Pune" }, kind: "transaction",
  type: "payout", amountMinor: 100, currency: "INR", payeeId: "bnk_1", payeeIsNew: true, status: "approved" } as TripwireEvent;

test("P2: a decision sees every agent's signals on the account, or its device, IP or payee, from the 72 hours before, but its own event's", async () => {
  const db = await openDb();
  const written = [signal("none", 99), signal("account", 90, { accountId: "acc_1", entities: {} }), signal("device", 91, { agent: "txn", entities: { deviceId: "dev_1" } }),
    signal("ip", 92, { entities: { ip: "1.1.1.1" } }), signal("payee", 93, { entities: { payeeId: "bnk_1" } }), signal("72h", 28, { accountId: "acc_1" }),
    signal("older", 27.9, { accountId: "acc_1" }), signal("later", 100.1, { accountId: "acc_1" }), signal("p1", 100, { accountId: "acc_1" })];
  await openJournal(db).signals(written);
  const store = storedSignals(db);
  assert.deepEqual((await store.recall("login", payment)).map((s) => s.eventId), ["account", "device", "ip", "payee", "72h", "p1"]);
  assert.deepEqual(await store.recall("login", payment), written.filter((s) => isRelevant(s, payment)), "what a replay's stores keep");
  assert.deepEqual((await store.forDecision("txn", payment)).map((s) => s.eventId), ["account", "device", "ip", "payee", "72h"]);
  await db.close();
});

test("P4: a flood of signals pushes out only those like its own: not a stronger one, another rule's, nor one that something else links", async () => {
  const db = await openDb();
  const everywhere = { accountId: "acc_1", entities: { deviceId: "dev_1", ip: "1.1.1.1" } };
  const before = [signal("stronger", 90, { ...everywhere, score: 0.8 }), signal("weaker", 90, { ...everywhere, score: 0.3 }), signal("rule", 90, { ...everywhere, ruleId: "device.shared" }),
    signal("payee", 90, { entities: { payeeId: "bnk_1" } })];
  const flood = Array.from({ length: 300 }, (_, i) => signal(`flood${i}`, 91 + i / 100, everywhere));
  await openJournal(db).signals([...before, ...flood]);
  assert.deepEqual(await storedSignals(db).recall("login", payment), [...before, ...flood.slice(-100)]);
  await db.close();
});
