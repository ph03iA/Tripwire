import type { Action, AgentName, RunSummary, TripwireEvent } from "../engine";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

/** Times are UTC, as in the run record and the trace. */
export const fmtDate = (t: string | number) => {
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
export const fmtClock = (t: string | number, seconds = false) => {
  const d = new Date(t);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}${seconds ? `:${two(d.getUTCSeconds())}` : ""}`;
};
export const fmtTime = (t: string | number) => `${fmtDate(t)} · ${fmtClock(t)}`;
export const fmtInr = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;
export const fmtRisk = (risk: number) => risk.toFixed(2);
export const fmtCount = (n: number) => n.toLocaleString("en-US");
export const count = (n: number, word: string, plural = `${word}s`) => `${fmtCount(n)} ${n === 1 ? word : plural}`;
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const ACTION_LABEL: Record<Action, string> = { ALLOW: "ALLOW", STEP_UP: "STEP-UP", BLOCK: "BLOCK" };
export const MODE_LABEL: Record<RunSummary["meko"], string> = { off: "MEKO OFF", dry: "SIMULATED", on: "LIVE" };
const RUN_MODE: Record<RunSummary["meko"], string> = { off: "Meko off", dry: "Meko on, simulated", on: "Meko on, live" };
/** What each kind of run is, in a sentence for someone new to the project. */
export const MODE_NOTE: Record<RunSummary["meko"], string> = {
  off: "Meko is off in this run: the baseline, each agent alone",
  dry: "Meko on, simulated: the whole Meko pipeline against a local stand-in, so it spends no quota",
  on: "Meko on, live: every Meko call went to the real account",
};

/** The streams kept out of tuning, whose runs are the README's results (PRD D5): the engine's HELD_OUT, which a test compares. */
export const HELD_OUT = [101, 102, 103, 104, 105];
export const isHeldOut = (r: Pick<RunSummary, "seed">) => HELD_OUT.includes(r.seed);
/**
 * How the run picker names a run: "Meko on, simulated · learns · rule agents · Dec 5 21:07". A run with Meko off can't learn, so
 * it doesn't say. A held-out stream's run starts with "Stream 101".
 */
export const runLabel = (r: Pick<RunSummary, "seed" | "meko" | "learning" | "agents" | "startedAt" | "status">) =>
  [...(isHeldOut(r) ? [`Stream ${r.seed}`] : []), RUN_MODE[r.meko], ...(r.meko === "off" ? [] : [r.learning ? "learns" : "no learning"]), r.agents === "llm" ? "AI agents" : "rule agents",
    `${fmtDate(r.startedAt)} ${fmtClock(r.startedAt)}`, ...(r.status === "failed" ? ["failed"] : [])].join(" · ");
export const AGENT_LABEL: Record<AgentName, string> = { login: "Login", device: "Device", txn: "Transaction", support: "Support" };
export const AGENTS: AgentName[] = ["login", "device", "txn", "support"];

const FIELD: Record<string, string> = { email: "email", phone: "phone", password: "password", payout_method: "payout method", "2fa_off": "two-factor" };
const words = (s: string) => s.replaceAll("_", " ");

type ByKind<T> = { [K in TripwireEvent["kind"]]: (e: Extract<TripwireEvent, { kind: K }>) => T };
const on = <T>(table: ByKind<T>, e: TripwireEvent): T => (table[e.kind] as (e: TripwireEvent) => T)(e);

const KIND: ByKind<string> = {
  login: (e) => (e.success ? "login" : "failed login"),
  password_reset: () => "password reset",
  account_change: (e) => (e.field === "2fa_off" ? "two-factor off" : `${FIELD[e.field]} change`),
  support_contact: (e) => `support ${e.channel}`,
  transaction: (e) => words(e.type),
  step_up_result: () => "one-time code",
};

const DETAIL: ByKind<string> = {
  login: (e) => `${e.method}${e.failureReason ? `, ${words(e.failureReason)}` : ""} · ${e.geo.city} · ${e.deviceId}`,
  password_reset: (e) => `by ${e.channel} · ${e.geo.city}`,
  account_change: (e) => `in the ${e.channel} · ${e.geo.city}`,
  support_contact: (e) => `${words(e.intent)} · ${e.verification.method} ${e.verification.passed ? "passed" : "failed"} · ${e.callerGeo.city}`,
  transaction: (e) => `${fmtInr(e.amountMinor)}${e.payeeIsNew ? " to a new payee" : ""}${e.status === "declined" ? " · declined" : ""}`,
  step_up_result: (e) => (e.passed ? "passed" : "failed"),
};

/** What happened, in two words: "failed login", "email change", "payout". */
export const kindLabel = (e: TripwireEvent) => on(KIND, e);
/** The rest of what the event says: method, place, device, amount. */
export const detailLabel = (e: TripwireEvent) => on(DETAIL, e);
