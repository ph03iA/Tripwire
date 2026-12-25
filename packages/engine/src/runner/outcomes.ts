import { hasClient, isGuarded } from "../agents/types.js";
import type { AccountProfile, TripwireEvent } from "../types.js";

export type DenyRule = "lock.device" | "lock.recovery" | "lock.unverified-device";
/**
 * An event refused because of an earlier stop (PRD R2), with the rule that refused it and the stop it follows. Under
 * `lock.recovery` and `lock.unverified-device` it failed its code first.
 */
export type Denial = { eventId: string; accountId: string; rule: DenyRule; stopEventId: string };

/** The stop that locked a device. A BLOCK leaves it open whether it was right, until a code answers, and so does a person who reopens it (P5). */
export type Lock = { stopEventId: string; accountId: string; answered: boolean };
/** Locked devices, by device; locked accounts, with each one's first stop; and when a device last passed a code on an account. */
export type LockState = { devices: Map<string, Lock>; accounts: Map<string, string>; passed: Map<string, string> };
/** Not a failed login, which the password check already refused: it gets no code. */
const gotIn = (e: TripwireEvent) => e.kind !== "login" || e.success;

/**
 * Stops are final for the attacker (PRD R2). After a BLOCK or a failed step-up, the device that triggered it is
 * refused on every account, and the account asks for a one-time code before a payment or credential change from any
 * device that isn't in its profile and hasn't passed a code on it: the owner passes, and an attacker who fails is stopped.
 * A BLOCK gets no answer back, so when its device returns to that account it gets one recovery code. The owner passes,
 * which unlocks the device everywhere. An attacker fails, and is refused from then on like any other stop.
 */
export function locks(profile: (accountId: string) => AccountProfile | undefined, state: LockState = { devices: new Map(), accounts: new Map(), passed: new Map() }) {
  const { devices: lockedDevices, accounts: lockedAccounts, passed } = state;
  const pair = (accountId: string, deviceId: string) => `${accountId} ${deviceId}`;
  const isTrusted = (accountId: string, deviceId: string) =>
    profile(accountId)?.knownDevices.some((d) => d.id === deviceId) === true || passed.has(pair(accountId, deviceId));

  return {
    /** The device that triggered a stop is refused on every account, or asked for its recovery code first: the denial if that fails. */
    deny(e: TripwireEvent): Denial | null {
      const lock = hasClient(e) ? lockedDevices.get(e.deviceId) : undefined;
      if (!lock) return null;
      const asks = !lock.answered && lock.accountId === e.accountId && gotIn(e);
      return { eventId: e.id, accountId: e.accountId, rule: asks ? "lock.recovery" : "lock.device", stopEventId: lock.stopEventId };
    },
    /** A payment or credential change on a stopped account, from a device it doesn't trust, needs a code first: the denial if the code fails. */
    challenge(e: TripwireEvent): Denial | null {
      const stopEventId = lockedAccounts.get(e.accountId);
      if (!stopEventId || !isGuarded(e) || (hasClient(e) && isTrusted(e.accountId, e.deviceId))) return null;
      return { eventId: e.id, accountId: e.accountId, rule: "lock.unverified-device", stopEventId };
    },
    /** A failed code is an answer, so its device gets no recovery code after it. */
    stop(e: TripwireEvent, outcome: "blocked" | "failed") {
      if (hasClient(e)) {
        const lock = lockedDevices.get(e.deviceId) ?? { stopEventId: e.id, accountId: e.accountId, answered: false };
        lockedDevices.set(e.deviceId, { ...lock, answered: lock.answered || outcome === "failed" });
      }
      if (!lockedAccounts.has(e.accountId)) lockedAccounts.set(e.accountId, e.id);
    },
    /** A passed code: whoever holds the device holds the account's phone, so a lock on the device was a mistake. */
    verify(e: TripwireEvent) {
      if (!hasClient(e)) return;
      passed.set(pair(e.accountId, e.deviceId), e.ts);
      lockedDevices.delete(e.deviceId);
    },
    /** A person gives a device that failed its code one more recovery code (P5). Returns its lock, or nothing when no such lock is on it. */
    reopen(deviceId: string): Lock | undefined {
      const lock = lockedDevices.get(deviceId);
      if (!lock?.answered) return undefined;
      lockedDevices.set(deviceId, { ...lock, answered: false });
      return lock;
    },
    /** Whether a device has passed a code on an account. */
    verified: (accountId: string, deviceId: string) => passed.has(pair(accountId, deviceId)),
    /** When the event's device last passed a code on its account, if it has. */
    passedAt: (e: TripwireEvent) => (hasClient(e) ? passed.get(pair(e.accountId, e.deviceId)) : undefined),
  };
}
export type Locks = ReturnType<typeof locks>;
