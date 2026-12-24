import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccountProfile, TripwireEvent } from "../types.js";
import { locks } from "./outcomes.js";

const profile = (id: string) => ({ id, home: { country: "IN", city: "Mumbai" }, phone: "", email: "", knownPayees: [],
  knownDevices: [{ id: `dev_${id}`, userAgent: "ua" }] }) as unknown as AccountProfile;
const at = (min: number) => new Date(Date.UTC(2026, 10, 5, 10, min)).toISOString();
const login = (id: string, accountId: string, deviceId: string, min = 0, success = true) => ({ id, accountId, deviceId, ts: at(min), kind: "login", success,
  method: "password", ip: "27.55.1.1", geo: { country: "IN", city: "Mumbai" }, userAgent: "ua" }) as TripwireEvent;
const reset = (id: string, accountId: string, deviceId: string, min = 0) => ({ ...login(id, accountId, deviceId, min), kind: "password_reset" }) as unknown as TripwireEvent;
const rule = (d: { rule: string; stopEventId: string } | null) => (d ? [d.rule, d.stopEventId] : null);

test("R2: a blocked device back on its account gets a recovery code; a failed login and every other account refuse it outright", () => {
  const l = locks(profile);
  l.stop(login("b1", "acc_1", "dev_x"), "blocked");
  assert.deepEqual(rule(l.deny(login("e1", "acc_1", "dev_x", 5))), ["lock.recovery", "b1"]);
  assert.deepEqual(rule(l.deny(reset("e2", "acc_1", "dev_x", 5))), ["lock.recovery", "b1"]);
  assert.deepEqual(rule(l.deny(login("e3", "acc_1", "dev_x", 5, false))), ["lock.device", "b1"], "the password check already refused it");
  assert.deepEqual(rule(l.deny(login("e4", "acc_2", "dev_x", 5))), ["lock.device", "b1"]);
  assert.equal(l.deny(login("e5", "acc_1", "dev_y", 5)), null, "another device isn't locked");
});

test("R2: a passed recovery code unlocks the device everywhere, and the account still asks devices it doesn't trust for a code", () => {
  const l = locks(profile);
  l.stop(reset("b1", "acc_1", "dev_x"), "blocked");
  assert.equal(l.passedAt(login("e1", "acc_1", "dev_x", 5)), undefined);
  l.verify(login("e1", "acc_1", "dev_x", 5));
  assert.equal(l.passedAt(reset("e2", "acc_1", "dev_x", 6)), at(5));
  assert.equal(l.passedAt(login("e2", "acc_2", "dev_x", 6)), undefined, "a code answers for its own account only");
  assert.deepEqual([l.deny(login("e2", "acc_1", "dev_x", 6)), l.deny(login("e3", "acc_2", "dev_x", 6)), l.challenge(reset("e4", "acc_1", "dev_x", 6))], [null, null, null]);
  assert.deepEqual(rule(l.challenge(reset("e5", "acc_1", "dev_y", 7))), ["lock.unverified-device", "b1"]);
  assert.equal(l.challenge(reset("e6", "acc_1", "dev_acc_1", 7)), null, "the profile's own device");
});

test("R2: a failed code is the answer, so its device is refused from then on without another", () => {
  const l = locks(profile);
  l.stop(login("b1", "acc_1", "dev_x"), "blocked");
  l.stop(login("e1", "acc_1", "dev_x", 5), "failed");
  assert.deepEqual(rule(l.deny(login("e2", "acc_1", "dev_x", 6))), ["lock.device", "b1"], "the recovery code failed");
  l.stop(login("s1", "acc_1", "dev_y"), "failed");
  assert.deepEqual(rule(l.deny(login("e3", "acc_1", "dev_y", 6))), ["lock.device", "s1"], "a failed step-up gets no recovery code");
});

test("R2: a device blocked again after its recovery code gets one more", () => {
  const l = locks(profile);
  l.stop(login("b1", "acc_1", "dev_x"), "blocked");
  l.verify(login("e1", "acc_1", "dev_x", 5));
  l.stop(reset("b2", "acc_1", "dev_x", 9), "blocked");
  assert.deepEqual(rule(l.deny(login("e2", "acc_1", "dev_x", 10))), ["lock.recovery", "b2"]);
});
