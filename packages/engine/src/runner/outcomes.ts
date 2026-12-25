import { hasClient } from "../agents/types.js";
import type { AccountProfile, Label, TripwireEvent } from "../types.js";

/**
 * The world simulator's answer to a step-up (PRD R3): the one-time code goes to the registered phone, which the real
 * owner holds and an attacker doesn't. No scenario gives the attacker the phone yet; one that did would pass here.
 */
export const otpPasses = (label: Label) => !label.attack;

export type DenyRule = "lock.device" | "lock.recovery" | "lock.unverified-device";
/**
 * An event refused because of an earlier stop (PRD R2), with the rule that refused it and the stop it follows. Under
 * `lock.recovery` and `lock.unverified-device` it failed its code first.
 */
export type Denial = { eventId: string; accountId: string; rule: DenyRule; stopEventId: string };

/** The events a stop guards on its account: payments and credential changes (R2). */
export const isGuarded = (e: TripwireEvent) => e.kind === "transaction" || e.kind === "account_change" || e.kind === "password_reset";

/** The stop that locked a device. A BLOCK leaves it open whether it was right, until a code answers. */
type Lock = { stopEventId: string; accountId: string; answered: boolean };
/** Not a failed login, which the password check already refused: it gets no code. */
const gotIn = (e: TripwireEvent) => e.kind !== "login" || e.success;

/**
 * Stops are final for the attacker (PRD R2). After a BLOCK or a failed step-up, the device that triggered it is
 * refused on every account, and the account asks for a one-time code before a payment or credential change from any
 * device that isn't in its profile and hasn't passed a code on it: the owner passes, and an attacker who fails is stopped.
 * A BLOCK gets no answer back, so when its device returns to that account it gets one recovery code. The owner passes,
 * which unlocks the device everywhere. An attacker fails, and is refused from then on like any other stop.
 */
export function locks(profile: (accountId: string) => AccountProfile | undefined) {
  const lockedDevices = new Map<string, Lock>(); // by device
  const lockedAccounts = new Map<string, string>(); // account → its first stop
  const passed = new Map<string, string>(); // account and device → when the device last passed a code there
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
    /** When the event's device last passed a code on its account, if it has. */
    passedAt: (e: TripwireEvent) => (hasClient(e) ? passed.get(pair(e.accountId, e.deviceId)) : undefined),
  };
}
export type Locks = ReturnType<typeof locks>;
