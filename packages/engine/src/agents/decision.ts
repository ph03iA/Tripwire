import type { AccountProfile, RiskSignal, SignalType, TripwireEvent } from "../types.js";
import { isCloselyLinked, noisyOr, sharesIp } from "./index.js";
import { isAiSignal } from "./review.js";
import { hasClient, onProbation } from "./types.js";

/** PRD C2, written out in knowledge/step-up-policy.md; a test checks that the two agree. */
export const BLOCK_AT = 0.8;
export const STEP_UP_AT = 0.5;
/** A signal this strong gets its event reviewed, whatever the event (PRD C1). */
export const REVIEW_SIGNAL_AT = 0.7;
const REVIEWED_CHARGE_MINOR = 1_000_000; // ₹10,000
const TRAVEL = new Set<SignalType>(["impossible_travel"]);

export type Action = "ALLOW" | "STEP_UP" | "BLOCK";
/** Why the decision agent reviewed an event: it's sensitive, or a signal on it reached REVIEW_SIGNAL_AT. */
export type Trigger = "sensitive" | "signal";
/**
 * Why an action was lowered: a BLOCK on travel alone on a device in the profile (travel), that only the agents' models
 * put at BLOCK (ai), that only a boost after a loss did (boost), that only a learned pattern on probation did
 * (probation), that only strangers' signals from the same IP address did (ip), or that only signals from before the
 * device's last passed code did (answered) becomes a STEP-UP; a STEP-UP that leans on the models' weak signals (ai-weak)
 * is allowed.
 */
export type Cap = "travel" | "ai" | "boost" | "probation" | "ip" | "answered" | "ai-weak";
/** A signal as a decision weighs it. When a loss has boosted its rule (L7), `score` includes the boost and `base` is the rule's own. */
export type Weighed = RiskSignal & { base?: number };
const unboosted = ({ base, ...s }: Weighed): Weighed => (base === undefined ? s : { ...s, score: base });
/** A model signal this strong can ask for a code on its own; weaker ones need the rules' own evidence beside them. */
export const AI_STEP_UP_AT = 0.7;
export type Verdict = {
  action: Action;
  risk: number; // noisy-OR of `used`
  used: Weighed[]; // the strongest signal of each type, strongest first
  capped: boolean; // the action was lowered, for the reason in `cap`
  cap?: Cap;
  floor?: true; // a model's ALLOW was raised to a STEP-UP: the rules alone would block (judgment.ts)
  reasoning: string;
};

/** C1: every credential or payout change, password reset, transfer and payout, and card charges of ₹10,000 or more. */
export function isSensitive(e: TripwireEvent): boolean {
  if (e.kind === "account_change" || e.kind === "password_reset") return true;
  return e.kind === "transaction" && (e.type !== "card_charge" || e.amountMinor >= REVIEWED_CHARGE_MINOR);
}

/** Whether the event gets a decision, given the signals on it the decision agent can see; null means it's allowed without review. */
export function triggerOf(e: TripwireEvent, signalsOnEvent: RiskSignal[]): Trigger | null {
  if (isSensitive(e)) return "sensitive";
  return signalsOnEvent.some((s) => s.score >= REVIEW_SIGNAL_AT) ? "signal" : null;
}

/** The one-line reason in the allow ledger for an event the decision agent didn't review (C1). */
export const UNREVIEWED = `not reviewed: not a sensitive event, and no signal of ${REVIEW_SIGNAL_AT} or more`;

/**
 * C2: risk is the noisy-OR of the strongest signal of each type among the signals the decision agent sees for the
 * event (the caller has already kept only same-entity signals from the last 72 hours). ≥ BLOCK_AT blocks, ≥ STEP_UP_AT
 * steps up, anything lower is allowed, within the caps of `capAction`. `passedAt` is when the event's device last passed
 * a one-time code on the account. Pure: no time, no I/O.
 */
export function decide(e: TripwireEvent, signals: Weighed[], profile: AccountProfile | undefined, passedAt?: string): Verdict {
  const used = strongestPerType(signals);
  const risk = riskOf(signals);
  const { action, cap } = capAction(actionFor(risk), e, signals, used, profile, passedAt);
  return { action, risk, used, capped: cap !== undefined, ...(cap ? { cap } : {}), reasoning: reasoningFor(e, action, risk, used, cap) };
}

/**
 * The caps the rules and the decision model both obey. Travel alone on a device in the profile never blocks (C2). The
 * agents' models (M2.5) can't block on their own: a BLOCK needs the rules' own signals to reach BLOCK_AT, while a
 * STEP-UP still stops an attacker (R3). Nor can a boost after a loss (L7), a learned pattern on probation (L6), or
 * signals that only an IP address links to the event, since a mobile carrier puts thousands of customers behind one:
 * without them, the rule signals must still reach BLOCK_AT. A code the device passed on the account answers for the
 * signals before it, the event's own included when it passed at the door (R2): a BLOCK needs the ones since then to
 * reach BLOCK_AT, while the older ones can still ask for another code. The models' weak signals can't ask for a code
 * either: a STEP-UP that uses one needs the rules' own signals to reach STEP_UP_AT, or a model signal of AI_STEP_UP_AT
 * or more. One that uses only rule signals is the decision model's own judgment, and stands.
 */
export function capAction(want: Action, e: TripwireEvent, signals: Weighed[], used: Weighed[], profile: AccountProfile | undefined,
  passedAt?: string): { action: Action; cap?: Cap } {
  const cap = want === "BLOCK" ? blockCap(e, signals, used, profile, passedAt) : undefined;
  const action = cap ? "STEP_UP" : want;
  if (cap !== "travel" && action === "STEP_UP" && leansOnWeakModelSignals(signals, used)) return { action: "ALLOW", cap: "ai-weak" };
  return cap ? { action, cap } : { action };
}

/** Why a BLOCK can't stand, if it can't. Each step leaves out what can't block on its own, and the first to drop below BLOCK_AT is the reason. */
function blockCap(e: TripwireEvent, signals: Weighed[], used: Weighed[], profile: AccountProfile | undefined, passedAt = ""): Cap | undefined {
  if (isKnownDeviceTravel(e, used, profile)) return "travel";
  const without: [Cap, (left: Weighed[]) => Weighed[]][] = [
    ["ai", ruleSignals],
    ["boost", (left) => left.map(unboosted)],
    ["probation", (left) => left.filter((s) => !onProbation(s))],
    ["ip", (left) => left.filter((s) => isCloselyLinked(s, e) || !sharesIp(s, e))], // not what a model looked up by another entity
    ["answered", (left) => left.filter((s) => s.ts > passedAt)],
  ];
  let left = signals;
  for (const [cap, leaveOut] of without) {
    left = leaveOut(left);
    if (riskOf(left) < BLOCK_AT) return cap;
  }
  return undefined;
}

/** The boosted rules behind a STEP-UP (L7): without their boosts the rules would have allowed the event, so its code answers for them. */
export function boostsBehind(v: Verdict, e: TripwireEvent, signals: Weighed[], profile: AccountProfile | undefined, passedAt?: string): string[] {
  const boosted = v.used.filter((s) => s.base !== undefined).map((s) => s.ruleId);
  if (v.action !== "STEP_UP" || boosted.length === 0) return [];
  return decide(e, signals.map(unboosted), profile, passedAt).action === "ALLOW" ? boosted : [];
}

function leansOnWeakModelSignals(signals: Weighed[], used: Weighed[]): boolean {
  const strong = signals.some((s) => isAiSignal(s) && s.score >= AI_STEP_UP_AT);
  return used.some(isAiSignal) && !strong && riskOf(ruleSignals(signals)) < STEP_UP_AT;
}

const ruleSignals = (signals: Weighed[]) => signals.filter((s) => !isAiSignal(s));
const riskOf = (signals: Weighed[]) => noisyOr(strongestPerType(signals).map((s) => s.score));
const actionFor = (risk: number): Action => (risk >= BLOCK_AT ? "BLOCK" : risk >= STEP_UP_AT ? "STEP_UP" : "ALLOW");

/** Ties go to the newer signal, then the earlier event ID, so the input order never changes the result. */
function strongestPerType(signals: Weighed[]): Weighed[] {
  const best = new Map<SignalType, Weighed>();
  for (const s of signals) {
    const held = best.get(s.type);
    if (!held || stronger(s, held)) best.set(s.type, s);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.type.localeCompare(b.type));
}

const stronger = (a: RiskSignal, b: RiskSignal) =>
  a.score !== b.score ? a.score > b.score : a.ts !== b.ts ? a.ts > b.ts : a.eventId < b.eventId;

function isKnownDeviceTravel(e: TripwireEvent, used: RiskSignal[], profile: AccountProfile | undefined): boolean {
  if (!hasClient(e) || !used.every((s) => TRAVEL.has(s.type))) return false;
  return profile?.knownDevices.some((d) => d.id === e.deviceId) ?? false;
}

const POLICY: Record<Action, string> = {
  BLOCK: `risk of ${BLOCK_AT} or more is blocked`,
  STEP_UP: `risk from ${STEP_UP_AT} up to ${BLOCK_AT} gets a one-time code to the registered phone`,
  ALLOW: `risk under ${STEP_UP_AT} is allowed`,
};
const LABEL: Record<Action, string> = { BLOCK: "BLOCK", STEP_UP: "STEP-UP", ALLOW: "ALLOW" };

/** The plain-English "why": a template over the verdict, so nothing in it is generated text. */
const CAPPED_FROM: Record<Cap, Action> = { travel: "BLOCK", ai: "BLOCK", boost: "BLOCK", probation: "BLOCK", ip: "BLOCK", answered: "BLOCK", "ai-weak": "STEP_UP" };

export const CAP_REASON: Record<Cap, string> = {
  travel: " The only risk is travel, on a device in the account's profile, so it's capped at STEP-UP.",
  ai: " Only the agents' models put it at BLOCK level, so it's capped at STEP-UP: a block needs the rules' own evidence.",
  boost: " Without the boost its rules got after a loss, the signals don't reach 0.8, so it's capped at STEP-UP.",
  probation: " Without the learned pattern, which is still on probation, the other signals don't reach 0.8, so it's capped at STEP-UP.",
  ip: " Without the signals on other accounts that share only its IP address, the rest don't reach 0.8, so it's capped at STEP-UP.",
  answered: " The device has passed a one-time code on the account, and the signals since then don't reach 0.8, so it's capped at STEP-UP.",
  "ai-weak": " It leans on weak signals from the agents' models, so it's allowed: a code needs the rules' own signals to reach 0.5, or a model signal of 0.7 or more.",
};

/** Why a model's ALLOW became a code: what talks a model round, a crafted request included, can't undo the rules' block. */
export const FLOOR_REASON = " The rules' own evidence is at BLOCK level, so a model can't allow it: it gets a one-time code.";

/** For a boosted signal, where its score came from. */
export const boostNote = (s: Weighed) => (s.base === undefined ? "" : `, boosted from ${s.base} after a loss`);

/** The policy rule behind a verdict, as the record and the dashboard name it. */
export const policyRule = (v: Verdict): string =>
  v.floor ? "policy.block-floor" : v.cap ? `policy.${v.cap}-cap` : `policy.${v.action.toLowerCase().replace("_", "-")}`;

function reasoningFor(e: TripwireEvent, action: Action, risk: number, used: RiskSignal[], cap: Cap | undefined): string {
  if (used.length === 0) return `${LABEL[action]}: no risk signals visible for the account, its device, IP or payee in the last 72 hours.`;
  const parts = used.map((s) => `${s.type} ${s.score}${s.accountId === e.accountId ? "" : ` on ${s.accountId}`} (${s.ruleId}${boostNote(s)}: ${s.evidence})`);
  return `${LABEL[action]}: risk ${risk.toFixed(2)} from ${parts.join("; ")}. Policy: ${POLICY[cap ? CAPPED_FROM[cap] : action]}.${cap ? CAP_REASON[cap] : ""}`;
}
