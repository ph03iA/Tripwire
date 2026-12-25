import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import type { TripwireEvent } from "../types.js";
import { openStore } from "./store.js";

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 3, 10, minutes)).toISOString();
const client = { ip: "49.36.1.2", geo: { country: "IN", city: "Pune" }, deviceId: "dev_a", userAgent: "UA" };
const base = (id: string, minutes: number) => ({ id, ts: at(minutes), accountId: "acc_1" });

const fixture: TripwireEvent[] = [
  { ...base("e1", 0), ...client, kind: "login", success: false, method: "password", failureReason: "bad_password" },
  { ...base("e2", 1), ...client, geo: { country: "IN", city: "Delhi" }, kind: "login", success: false, method: "password" },
  { ...base("e3", 2), ...client, kind: "login", success: true, method: "password" },
  { ...base("e4", 3), ...client, kind: "transaction", type: "card_charge", amountMinor: 200, currency: "INR", merchantId: "m1", status: "approved" },
  { ...base("e5", 4), ...client, kind: "transaction", type: "card_charge", amountMinor: 900, currency: "INR", merchantId: "m2", status: "declined" },
  { ...base("e6", 5), ...client, kind: "transaction", type: "transfer", amountMinor: 1_000_000, currency: "INR", payeeId: "p1", payeeIsNew: true, status: "approved" },
  { ...base("e7", 6), ...client, kind: "password_reset", channel: "support" },
  { ...base("e8", 7), accountId: "acc_2", ip: "1.1.1.1", geo: { country: "IN", city: "Mumbai" }, deviceId: "dev_a", userAgent: "UA", kind: "login", success: true, method: "password" },
  { ...base("e9", 8), kind: "support_contact", channel: "phone", intent: "other", callerPhone: "+910", callerGeo: { country: "IN", city: "Goa" },
    verification: { method: "otp", passed: true } },
];

test("history queries answer from inserted events only", async () => {
  const store = await openStore();
  try {
    for (const e of fixture) await store.insert(e);
    assert.equal(await store.failedLogins("acc_1", at(0)), 2);
    assert.equal(await store.failedLogins("acc_1", at(1)), 1);
    // The last successful activity is the reset at minute 6 in Pune; the support call has no device location.
    assert.deepEqual(await store.lastActivity("acc_1"), { ts: new Date(at(6)), geo: { country: "IN", city: "Pune" } });
    assert.equal(await store.lastActivity("acc_9"), null);
    // A declined payment elsewhere doesn't move the customer: Delhi survives a later decline in Mumbai.
    const acc3 = { accountId: "acc_3", ...client, deviceId: "dev_c" };
    await store.insert({ ...base("d1", 10), ...acc3, geo: { country: "IN", city: "Delhi" }, kind: "login", success: true, method: "password" });
    await store.insert({ ...base("d2", 11), ...acc3, geo: { country: "IN", city: "Mumbai" }, kind: "transaction", type: "card_charge",
      amountMinor: 200, currency: "INR", merchantId: "m9", status: "declined" });
    assert.equal((await store.lastActivity("acc_3"))?.geo.city, "Delhi");
    await store.insert({ ...base("d3", 5), ...acc3, geo: { country: "IN", city: "Pune" }, kind: "login", success: true, method: "password" });
    assert.equal((await store.lastActivity("acc_3"))?.geo.city, "Delhi", "a login from before it, heard of late, isn't the last one");
    assert.equal(await store.resetSince("acc_1", at(6)), true);
    assert.equal(await store.resetSince("acc_1", at(6), "support"), true);
    assert.equal(await store.resetSince("acc_1", at(7)), false);
    assert.equal(await store.deviceSeenOnAccount("acc_1", "dev_a"), true);
    assert.equal(await store.deviceSeenOnAccount("acc_1", "dev_b"), false);
    assert.deepEqual(await store.deviceFirstUsed("acc_1", "dev_a"), new Date(at(2)), "the two failed logins before it don't count");
    assert.equal(await store.deviceFirstUsed("acc_1", "dev_b"), null);
    assert.equal(await store.otherAccountsOnDevice("dev_a", "acc_1", at(0)), 1);
    assert.equal(await store.otherAccountsOnDevice("dev_a", "acc_2", at(0)), 1);
    const since = (minutes: number) => store.otherAccountsOnDevice("dev_c", "acc_1", at(minutes));
    assert.deepEqual([await since(11), await since(12)], [1, 0], "acc_3 was last on it at minute 11: neither its first event nor the one heard of late says otherwise");
    assert.deepEqual(await store.smallCharges("acc_1", at(0)), { count: 2, merchants: ["m1", "m2"] });
    assert.deepEqual(await store.smallCharges("acc_9", at(0)), { count: 0, merchants: [] });
    // A failed login doesn't count as using a device; a charge with no merchant counts as a charge, not a merchant.
    const acc5 = { accountId: "acc_5", ...client, deviceId: "dev_f" };
    await store.insert({ ...base("f1", 20), ...acc5, kind: "login", success: false, method: "password", failureReason: "bad_password" });
    assert.equal(await store.deviceSeenOnAccount("acc_5", "dev_f"), false);
    await store.insert({ ...base("f2", 21), ...acc5, kind: "transaction", type: "card_charge", amountMinor: 100, currency: "INR", merchantId: "mx", status: "approved" });
    await store.insert({ ...base("f3", 22), ...acc5, kind: "transaction", type: "card_charge", amountMinor: 100, currency: "INR", status: "approved" });
    assert.deepEqual(await store.smallCharges("acc_5", at(0)), { count: 2, merchants: ["mx"] });
    assert.deepEqual(await store.medianAmount("acc_1"), { median: 900, count: 3 });
    assert.deepEqual(await store.medianAmount("acc_9"), { median: null, count: 0 });
  } finally {
    await store.close();
  }
});

test("L1: a case is measured on its account's hour and its browser's failed logins on any account, and its pattern on 30 days, codes left out", async () => {
  const store = await openStore();
  try {
    const login = (id: string, minutes: number, accountId: string, more: object = {}) =>
      ({ ...base(id, minutes), accountId, ...client, kind: "login", success: true, method: "password", ...more }) as TripwireEvent;
    const DAY = 24 * 60;
    const failed = { success: false, deviceId: "dev_9" };
    const stored = [login("old", -31 * DAY, "acc_2"), login("month", -30 * DAY, "acc_2"), login("own", -40 * DAY, "acc_1"), login("61min", -61, "acc_2"), login("hour", -60, "acc_2"),
      login("now", 0, "acc_1"), login("later", 1, "acc_1")];
    for (const e of stored) await store.insert(e);
    await store.insert({ ...base("now-otp", 0), kind: "step_up_result", passed: true });
    const ids = (events: TripwireEvent[]) => events.map((e) => e.id);
    assert.deepEqual(ids(await store.upTo(stored[5]!)), ["month", "61min", "hour", "now"]);
    // The account's hour and one earlier event from the device, then the browser's failed logins on any account: not everyone's hour.
    for (const e of [login("own-61min", -61, "acc_1", { deviceId: "dev_7" }), login("own-hour", -60, "acc_1", { deviceId: "dev_7" }),
      login("failed-61min", -61, "acc_3", failed), login("failed-hour", -60, "acc_3", failed), login("failed-now", 0, "acc_4", failed), login("failed-later", 1, "acc_4", failed),
      login("other-browser", -5, "acc_3", { ...failed, userAgent: "Other/1.0" })]) await store.insert(e);
    assert.deepEqual(ids(await store.nearby(stored[5]!)), ["own", "now", "own-hour", "failed-hour", "failed-now"]);
    const call = { ...base("call", 0), kind: "support_contact" } as TripwireEvent;
    assert.deepEqual(ids(await store.nearby(call)), ["now", "own-hour"], "a support contact has no device and no browser");
    assert.deepEqual(await store.events(["now", "nobody", "old"]), [stored[0], stored[5]]);
  } finally {
    await store.close();
  }
});

test("P4: whoever floods an account and its device hides nothing that came before, and counts stop at 1,000", async () => {
  const store = await openStore();
  const paid = { ...client, kind: "transaction", currency: "INR", status: "approved" } as const;
  await store.insert({ ...base("other", 0), accountId: "acc_2", ...client, kind: "login", success: true, method: "password" });
  await store.insert({ ...base("reset", 1), ...client, kind: "password_reset", channel: "support" });
  await store.insert({ ...base("small", 2), ...paid, type: "card_charge", amountMinor: 200, merchantId: "m1" });
  await store.insert({ ...base("large", 3), ...paid, type: "transfer", amountMinor: 1_000, payeeId: "p1" });
  for (let i = 0; i < 1_100; i++) {
    await store.insert({ ...base(`guess${i}`, 4 + i / 100), ...client, kind: "login", success: false, method: "password" });
    await store.insert({ ...base(`chat${i}`, 4 + i / 100), kind: "support_contact", channel: "chat", intent: "other", callerPhone: "+910",
      callerGeo: { country: "IN", city: "Goa" }, verification: { method: "otp", passed: true } });
  }
  assert.equal(await store.failedLogins("acc_1", at(0)), 1_000);
  assert.deepEqual(await store.lastActivity("acc_1"), { ts: new Date(at(3)), geo: client.geo });
  assert.equal(await store.resetSince("acc_1", at(0), "support"), true);
  assert.equal(await store.deviceSeenOnAccount("acc_1", "dev_a"), true);
  assert.deepEqual(await store.deviceFirstUsed("acc_1", "dev_a"), new Date(at(1)));
  assert.equal(await store.otherAccountsOnDevice("dev_a", "acc_1", at(0)), 1);
  assert.deepEqual(await store.smallCharges("acc_1", at(0)), { count: 1, merchants: ["m1"] });
  assert.deepEqual(await store.medianAmount("acc_1"), { median: 600, count: 2 });
  await store.close();
});

test("replayed in order, no query ever sees the event being processed or a later one", async () => {
  const { events } = generate(42);
  const sample = events.slice(0, 400);
  const store = await openStore();
  try {
    for (const [i, e] of sample.entries()) {
      const earlier = sample.slice(0, i).filter((x) => x.accountId === e.accountId);
      const expectedFailures = earlier.filter((x) => x.kind === "login" && !x.success).length;
      assert.equal(await store.failedLogins(e.accountId, "2026-01-01T00:00:00Z"), expectedFailures, `at ${e.id}`);
      const last = await store.lastActivity(e.accountId);
      if (last) assert.ok(last.ts.getTime() <= Date.parse(e.ts), `at ${e.id}: saw a later event`);
      await store.insert(e);
    }
  } finally {
    await store.close();
  }
});

test("a refused event stays an attempt, but never counts as something that happened", async () => {
  const store = await openStore();
  try {
    const mumbai = { ...client, geo: { country: "IN", city: "Mumbai" } };
    const bangkok = { ip: "27.55.1.1", geo: { country: "TH", city: "Bangkok" }, deviceId: "dev_x", userAgent: "UA" };
    await store.insert({ ...base("r1", 0), ...mumbai, kind: "login", success: true, method: "password" });
    await store.insert({ ...base("r2", 10), ...bangkok, kind: "transaction", type: "payout", amountMinor: 6_000_000, currency: "INR", payeeId: "bnk",
      payeeIsNew: true, status: "approved" });
    await store.insert({ ...base("r3", 11), ...bangkok, kind: "transaction", type: "card_charge", amountMinor: 100, currency: "INR", merchantId: "m1",
      status: "approved" });
    await store.insert({ ...base("r4", 12), ...bangkok, kind: "password_reset", channel: "support" });
    for (const id of ["r2", "r3", "r4"]) await store.setRefused(id, true);
    assert.equal((await store.lastActivity("acc_1"))?.geo.city, "Mumbai", "the refused payout didn't move the customer");
    assert.equal(await store.deviceSeenOnAccount("acc_1", "dev_x"), false, "the refused device never got in");
    assert.equal(await store.deviceFirstUsed("acc_1", "dev_x"), null);
    assert.deepEqual(await store.medianAmount("acc_1"), { median: null, count: 0 }, "nothing was paid");
    assert.equal(await store.resetSince("acc_1", at(0)), false, "the password wasn't reset");
    assert.deepEqual(await store.smallCharges("acc_1", at(0)), { count: 1, merchants: ["m1"] }, "but a refused charge was still tried");
    assert.equal(await store.otherAccountsOnDevice("dev_x", "acc_2", at(0)), 1, "and the device was still used against the account");
  } finally {
    await store.close();
  }
});
