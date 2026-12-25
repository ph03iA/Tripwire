import { ATTACK_ACCOUNTS, ATTACK_FAILURES, groupNumbers, PATTERN_WINDOW_MS } from "../agents/readings.js";
import { hasClient, isGuarded } from "../agents/types.js";
import type { TripwireEvent } from "../types.js";

/**
 * What code measures about a closed case (PRD L1): the analyst picks from these, and a learned pattern matches on them.
 * The case is the account's events in the hour up to its close. The spray is every failed login in that hour that shares
 * the closing event's browser string, on any account.
 */
export type Spray = { accounts: number; failedLogins: number; medianGapS: number; minutes: number };
export type Indicators = {
  browser?: { userAgent: string; share: number }; // the closing event's browser, and its share of known devices
  spray?: Spray; // only when it reaches the pattern alarm's thresholds
  newDevice?: boolean; // the closing event's device: one the account had never used
  payees: { id: string; isNew: boolean }[];
  sequence: string[]; // the case's events, in order
};
export type IndicatorKey = "browser" | "spray" | "newDevice" | "payees" | "sequence";
/** A pattern: the indicators the analyst picked, with their measured values. */
export type Pattern = { keys: IndicatorKey[]; indicators: Indicators };
/** What the app knows besides the stored events: a browser's share of known devices, and the devices in each profile. */
export type Known = { share(userAgent: string): number; device(accountId: string, deviceId: string): boolean };

/** `seen`: what `nearby` gives for the closing event, and that event itself. */
export function measureCase(closing: TripwireEvent, seen: TripwireEvent[], known: Known): Indicators {
  const events = caseEvents(seen, closing);
  const payees = events.flatMap((e) => (e.kind === "transaction" && e.payeeId ? [{ id: e.payeeId, isNew: e.payeeIsNew === true }] : []));
  const sequence = events.map(stepOf);
  if (!hasClient(closing)) return { payees, sequence };
  const spray = sprayOf(closing.userAgent, inHourBefore(seen, closing));
  const browser = { userAgent: closing.userAgent, share: Math.round(known.share(closing.userAgent) * 1000) / 1000 };
  return { browser, ...(spray && { spray }), newDevice: isNewDevice(closing, seen, known), payees, sequence };
}

/** The keys a case has a value for: the only ones the analyst may pick. */
export function measuredKeys(i: Indicators): IndicatorKey[] {
  const has: Record<IndicatorKey, boolean> = { browser: !!i.browser, spray: !!i.spray, newDevice: i.newDevice === true, payees: i.payees.length > 0,
    sequence: i.sequence.length > 0 };
  return (Object.keys(has) as IndicatorKey[]).filter((k) => has[k]);
}

/**
 * Whether a pattern matches a successful login, on what's visible there (PRD A6): the same browser string; with a spray
 * in the pattern, failed logins with that string in the hour before, on at least half its accounts, with a median gap
 * within a factor of two of its own; with a new device in it, a device the account had never used. A login can't show
 * payees or what comes next, so those never count, and a pattern without a browser string never matches a login.
 */
export function matchesLogin(p: Pattern, e: TripwireEvent, seen: TripwireEvent[], known: Known): boolean {
  if (e.kind !== "login" || !e.success || !p.keys.includes("browser") || !sameClient(p, e, seen, known)) return false;
  return !p.keys.includes("spray") || sprayLike(p.indicators.spray!, sprayOf(e.userAgent, inHourBefore(seen, e)));
}

/**
 * Whether a pattern matches a payment to a new payee: one that was new to its case too. The payee is enough on its own,
 * since an attacker changes browsers more easily than mule accounts.
 */
export const matchesPayee = (p: Pattern, e: TripwireEvent): boolean =>
  e.kind === "transaction" && e.payeeIsNew === true && p.keys.includes("payees") && p.indicators.payees.some((x) => x.isNew && x.id === e.payeeId);

/**
 * Whether a payment or credential change completes a pattern's sequence: the account's hour holds its steps in order,
 * with or without others between them, and this event is the last. A sequence is weak alone, so a browser or a new device
 * in the pattern must hold here too.
 */
export function matchesSequence(p: Pattern, e: TripwireEvent, seen: TripwireEvent[], known: Known): boolean {
  if (!isGuarded(e) || !p.keys.includes("sequence") || !endsIn(p, e) || !sameClient(p, e, seen, known)) return false;
  const before = caseEvents(seen, e).filter((x) => x.id !== e.id); // when it's recalled, the event isn't stored yet
  let next = 0;
  for (const step of [...before, e].map(stepOf)) if (step === p.indicators.sequence[next]) next++;
  return next === p.indicators.sequence.length;
}

/** Whether the event is a sequence's last step, so it could complete it. */
export const endsIn = (p: Pattern, e: TripwireEvent) => p.indicators.sequence.at(-1) === stepOf(e);

/**
 * The events outside the case, up to its close, that the pattern would have matched: what the approver sees (L3). Each is
 * checked against what it's measured on, its account's events and the pattern's browser failing logins, not against everyone's.
 */
export function wouldHaveMatched(p: Pattern, closing: TripwireEvent, seen: TripwireEvent[], known: Known): string[] {
  const before = seen.filter((e) => e.ts <= closing.ts);
  const byAccount = Map.groupBy(before, (e) => e.accountId);
  const failed = p.keys.includes("browser") ? before.filter((e) => e.kind === "login" && !e.success && hasBrowser(p, e)) : [];
  const matches = (e: TripwireEvent) => {
    const own = byAccount.get(e.accountId)!;
    return matchesPayee(p, e) || matchesSequence(p, e, own, known) || (hasBrowser(p, e) && matchesLogin(p, e, [...own, ...failed], known));
  };
  return before.filter((e) => e.accountId !== closing.accountId && matches(e)).map((e) => e.id);
}

/** The account's own events in the hour up to one of them. */
export const caseEvents = (seen: TripwireEvent[], at: TripwireEvent) => inHourBefore(seen.filter((e) => e.accountId === at.accountId), at);

/** The browser string and the new device, where the pattern has them. */
function sameClient(p: Pattern, e: TripwireEvent, seen: TripwireEvent[], known: Known): boolean {
  if (p.keys.includes("browser") && !hasBrowser(p, e)) return false;
  return !p.keys.includes("newDevice") || isNewDevice(e, seen, known);
}

const hasBrowser = (p: Pattern, e: TripwireEvent) => hasClient(e) && e.userAgent === p.indicators.browser?.userAgent;

/** Every time is written the same way, in UTC, so as text they compare in time order. */
function inHourBefore(seen: TripwireEvent[], at: TripwireEvent): TripwireEvent[] {
  const since = new Date(Date.parse(at.ts) - PATTERN_WINDOW_MS).toISOString();
  return seen.filter((e) => e.ts >= since && e.ts <= at.ts);
}

function sprayLike(learned: Spray, now: Spray | undefined): boolean {
  if (!now) return false;
  return now.accounts >= Math.ceil(learned.accounts / 2) && now.medianGapS >= learned.medianGapS / 2 && now.medianGapS <= learned.medianGapS * 2;
}

function sprayOf(userAgent: string, hour: TripwireEvent[]): Spray | undefined {
  const failed = hour.filter((e) => e.kind === "login" && !e.success && e.userAgent === userAgent);
  const n = failed.length ? groupNumbers(failed) : undefined;
  if (!n || n.accounts < ATTACK_ACCOUNTS || n.failedLogins < ATTACK_FAILURES) return undefined;
  return { accounts: n.accounts, failedLogins: n.failedLogins, medianGapS: n.medianGapS, minutes: n.minutes };
}

/** A device the account's profile doesn't list and no earlier stored event of the account used. */
function isNewDevice(e: TripwireEvent, seen: TripwireEvent[], known: Known): boolean {
  if (!hasClient(e) || known.device(e.accountId, e.deviceId)) return false;
  return !seen.some((x) => x.ts < e.ts && x.accountId === e.accountId && hasClient(x) && x.deviceId === e.deviceId);
}

const STEP: Partial<Record<TripwireEvent["kind"], (e: never) => string>> = {
  login: (e: { success: boolean }) => (e.success ? "login" : "failed login"),
  account_change: (e: { field: string }) => `${e.field.replaceAll("_", " ")} change`,
  password_reset: (e: { channel: string }) => `password reset (${e.channel})`,
  transaction: (e: { type: string; payeeIsNew?: boolean }) => `${e.type.replace("_", " ")}${e.payeeIsNew ? " to a new payee" : ""}`,
  support_contact: (e: { channel: string; intent: string }) => `support ${e.channel} (${e.intent.replaceAll("_", " ")})`,
};
/** An event as a step of a sequence. */
export const stepOf = (e: TripwireEvent) => STEP[e.kind]?.(e as never) ?? e.kind;
