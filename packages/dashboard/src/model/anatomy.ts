import type { AgentName, Case, Decision, Denial, Retrieval, RiskSignal, SignalType, TripwireEvent } from "../engine";
import { BLOCK_AT, STEP_UP_AT } from "./overview";
import { signalKey, type RunIndex } from "./run";

export type UsedSignal = {
  key: string; // "<eventId>/<ruleId>", as the decision lists it
  agent: AgentName;
  ruleId: string;
  type: SignalType;
  score: number; // as the decision weighed it
  base?: number; // the rule's own score, when a loss had boosted it (L7)
  evidence: string;
  eventId: string;
  memoryId?: string; // its Meko memory, in an ON or dry run
  from: number; // its share of the combined risk: [from, to]
  to: number;
};
export type PatternLink = { case: Case; memoryId?: string }; // no memory in a live service: it looks for patterns in its own database
/** One decision, taken apart (U3): what it weighed, how the risk adds up, and what Meko gave it. */
export type Anatomy = {
  event: TripwireEvent;
  decision: Decision;
  used: UsedSignal[]; // strongest first
  combined: number; // noisy-OR of the signals used: the decision's risk when the rules decided
  policyRule?: string; // policy.block, policy.step-up…
  pattern?: PatternLink;
  modelDecided: boolean;
};

/** Each score's share of their noisy-OR, in the order given: the segments run end to end from 0 to the combined risk. */
export function riskSegments(scores: number[]): { from: number; to: number }[] {
  let reached = 0;
  return scores.map((s) => {
    const from = reached;
    reached = 1 - (1 - reached) * (1 - s);
    return { from, to: reached };
  });
}

export function decisionAnatomy(run: RunIndex, eventId: string): Anatomy | undefined {
  const [event, decision] = [run.event.get(eventId), run.decision.get(eventId)];
  if (!event || !decision) return undefined;
  const signals = decision.signalsUsed.flatMap((key) => usedSignal(run, decision, key)).sort((a, b) => b.score - a.score);
  const segments = riskSegments(signals.map((s) => s.score));
  const used = signals.map((s, i) => ({ ...s, ...segments[i]! }));
  const matched = used.find((s) => s.type === "pattern_match");
  const pattern = matched && patternBehind(run, matched.eventId);
  return {
    event,
    decision,
    used,
    combined: Math.round((used.at(-1)?.to ?? 0) * 1e6) / 1e6, // rounded as the engine's noisyOr rounds
    policyRule: decision.rulesApplied.findLast((r) => r.startsWith("policy.")),
    ...(pattern ? { pattern } : {}),
    modelDecided: decision.decidedBy !== undefined && decision.decidedBy !== "rules",
  };
}

/** A signal the decision used: the shared one, or the agent's own finding when it stayed below the sharing bar. */
function usedSignal(run: RunIndex, { boosted }: Decision, key: string): Omit<UsedSignal, "from" | "to">[] {
  const shared: RiskSignal | undefined = run.signal.get(key);
  const s = shared ?? run.findings.get(key.slice(0, key.indexOf("/")))?.find((x) => signalKey(x) === key);
  if (!s) return [];
  const weighed = boosted?.[key];
  return [{ key, agent: s.agent, ruleId: s.ruleId, type: s.type, evidence: s.evidence, eventId: s.eventId, ...(weighed ? { score: weighed, base: s.score } : { score: s.score }),
    ...(shared?.memoryId ? { memoryId: shared.memoryId } : {}) }];
}

/** An agent's search for approved patterns (A6). The decision agent searches the same datapack, for passages to quote. */
export const isPatternSearch = (r: Retrieval) => r.tool === "knowledgebase_search" && r.agent !== "tripwire:decision";

/** The approved pattern behind a pattern_match. A live service names its case. */
export function patternBehind(run: RunIndex, eventId: string): PatternLink | undefined {
  const own = run.caseOf.get(run.matched?.get(eventId) ?? "");
  return own ? { case: own } : patternFound(run, eventId);
}

/** In a replay, the pattern search on its event names the memory it matched (A6). */
function patternFound(run: RunIndex, eventId: string): PatternLink | undefined {
  const search = (run.record.retrievals ?? []).find((r) => r.eventId === eventId && isPatternSearch(r) && r.usedIds.length > 0);
  const memoryId = search?.usedIds[0];
  const k = memoryId === undefined ? undefined : (run.record.cases ?? []).find((c) => c.review?.memoryId === memoryId);
  return k && memoryId ? { case: k, memoryId } : undefined;
}

/** What each policy rule says, in the words of the engine's own reasoning (model.test.ts holds the two together). */
export const POLICY_TEXT: Record<string, string> = {
  "policy.block": `risk of ${BLOCK_AT} or more is blocked`,
  "policy.step-up": `risk from ${STEP_UP_AT} up to ${BLOCK_AT} gets a one-time code to the registered phone`,
  "policy.allow": `risk under ${STEP_UP_AT} is allowed`,
  "policy.ai-cap": "Only the agents' models put it at BLOCK level, so it's capped at STEP-UP: a block needs the rules' own evidence.",
  "policy.boost-cap": "Without the boost its rules got after a loss, the signals don't reach 0.8, so it's capped at STEP-UP.",
  "policy.probation-cap": "Without the learned pattern, which is still on probation, the other signals don't reach 0.8, so it's capped at STEP-UP.",
  "policy.ip-cap": "Without the signals on other accounts that share only its IP address, the rest don't reach 0.8, so it's capped at STEP-UP.",
  "policy.answered-cap": "The device has passed a one-time code on the account, and the signals since then don't reach 0.8, so it's capped at STEP-UP.",
  "policy.known-device-cap": "The device is in the account's profile, so it's capped at STEP-UP: the owner can enter a code, while a block would lock them out.",
  "policy.ai-weak-cap":
    "It leans on weak signals from the agents' models, so it's allowed: a code needs the rules' own signals to reach 0.5, or a model signal of 0.7 or more.",
  "policy.block-floor": "The rules' own evidence is at BLOCK level, so a model can't allow it: it gets a one-time code.",
};

/** What a stopped device's recovery code said about the stop, once the device came back (R2). */
export function recoveryNote({ recovery, action }: Decision): string | undefined {
  const stop = action === "BLOCK" ? "block" : "stop";
  return recovery && (recovery.passed ? `passed at ${recovery.eventId}: the ${stop} was a mistake` : `failed at ${recovery.eventId}: the ${stop} was right`);
}

/** Why an event with no decision was refused at the door (R2). */
export const REFUSED: Record<Denial["rule"], string> = {
  "lock.device": "It was refused at the door: its device had been stopped, so it was never scored.",
  "lock.recovery": "Its device had been stopped on this account, so it was asked for a one-time code at the door. It didn't pass, so it was never scored.",
  "lock.unverified-device": "Its account had been stopped and doesn't trust this device, so it was asked for a one-time code at the door. It didn't pass, so it was never scored.",
};

/** A quoted passage: a live one starts with its place in the document ("Section: Step-up policy > Actions by risk"). */
export function splitQuote(text: string): { section?: string; body: string } {
  const head = /^Section: (.+)\n+/.exec(text);
  return head ? { section: head[1]!, body: text.slice(head[0].length) } : { body: text };
}

/** The case's trace in the Meko portal: its Observe link (with the project) and the case conversation as the session. */
export function traceUrl(portal: string | undefined, conversationId: string): string | undefined {
  if (!portal || !URL.canParse(portal)) return undefined;
  const url = new URL(portal);
  url.searchParams.set("session", conversationId);
  return url.toString();
}
