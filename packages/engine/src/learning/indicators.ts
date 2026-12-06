import { ATTACK_ACCOUNTS, ATTACK_FAILURES, groupNumbers, PATTERN_WINDOW_MS } from "../agents/readings.js";
import { hasClient } from "../agents/types.js";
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

/** `seen`: every stored event so far, the closing one included. */
export function measureCase(closing: TripwireEvent, seen: TripwireEvent[], known: Known): Indicators {
  const hour = inHourBefore(seen, closing);
  const caseEvents = hour.filter((e) => e.accountId === closing.accountId);
  const payees = caseEvents.flatMap((e) => (e.kind === "transaction" && e.payeeId ? [{ id: e.payeeId, isNew: e.payeeIsNew === true }] : []));
  const sequence = caseEvents.map(describe);
  if (!hasClient(closing)) return { payees, sequence };
  const spray = sprayOf(closing.userAgent, hour);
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
  if (e.kind !== "login" || !e.success || !p.keys.includes("browser") || p.indicators.browser?.userAgent !== e.userAgent) return false;
  if (p.keys.includes("newDevice") && !isNewDevice(e, seen, known)) return false;
  return !p.keys.includes("spray") || sprayLike(p.indicators.spray!, sprayOf(e.userAgent, inHourBefore(seen, e)));
}

/** The logins outside the case, up to its close, that the pattern would have matched: what the approver sees (L3). */
export function wouldHaveMatched(p: Pattern, closing: TripwireEvent, seen: TripwireEvent[], known: Known): string[] {
  const before = seen.filter((e) => e.ts <= closing.ts);
  return before.filter((e) => e.accountId !== closing.accountId && matchesLogin(p, e, before, known)).map((e) => e.id);
}

const inHourBefore = (seen: TripwireEvent[], at: TripwireEvent) =>
  seen.filter((e) => e.ts <= at.ts && Date.parse(at.ts) - Date.parse(e.ts) <= PATTERN_WINDOW_MS);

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

const DESCRIBE: Partial<Record<TripwireEvent["kind"], (e: never) => string>> = {
  login: (e: { success: boolean }) => (e.success ? "login" : "failed login"),
  account_change: (e: { field: string }) => `${e.field.replaceAll("_", " ")} change`,
  password_reset: (e: { channel: string }) => `password reset (${e.channel})`,
  transaction: (e: { type: string; payeeIsNew?: boolean }) => `${e.type.replace("_", " ")}${e.payeeIsNew ? " to a new payee" : ""}`,
  support_contact: (e: { channel: string; intent: string }) => `support ${e.channel} (${e.intent.replaceAll("_", " ")})`,
};
const describe = (e: TripwireEvent) => DESCRIBE[e.kind]?.(e as never) ?? e.kind;
