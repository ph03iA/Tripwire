import type { AgentName, Case, Decision, RiskSignal, SignalType, TripwireEvent } from "../engine";
import { signalKey, type RunIndex } from "./run";

export type UsedSignal = {
  key: string; // "<eventId>/<ruleId>", as the decision lists it
  agent: AgentName;
  ruleId: string;
  type: SignalType;
  score: number;
  evidence: string;
  eventId: string;
  memoryId?: string; // its Meko memory, in an ON or dry run
  from: number; // its share of the combined risk: [from, to]
  to: number;
};
export type PatternLink = { case: Case; memoryId: string };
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
  const signals = decision.signalsUsed.flatMap((key) => usedSignal(run, key)).sort((a, b) => b.score - a.score);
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
function usedSignal(run: RunIndex, key: string): Omit<UsedSignal, "from" | "to">[] {
  const shared: RiskSignal | undefined = run.signal.get(key);
  if (shared) return [{ key, agent: shared.agent, ruleId: shared.ruleId, type: shared.type, score: shared.score, evidence: shared.evidence, eventId: shared.eventId,
    ...(shared.memoryId ? { memoryId: shared.memoryId } : {}) }];
  const f = run.findings.get(key.slice(0, key.indexOf("/")))?.find((x) => signalKey(x) === key);
  return f ? [{ key, agent: f.agent, ruleId: f.ruleId, type: f.type, score: f.score, evidence: f.evidence, eventId: f.eventId }] : [];
}

/** The approved pattern behind a pattern_match: the device agent's pattern search names the memory it matched (A6). */
export function patternBehind(run: RunIndex, eventId: string): PatternLink | undefined {
  const search = (run.record.retrievals ?? []).find((r) => r.eventId === eventId && r.agent === "tripwire:device" && r.usedIds.length > 0);
  const memoryId = search?.usedIds[0];
  const k = memoryId === undefined ? undefined : (run.record.cases ?? []).find((c) => c.review?.memoryId === memoryId);
  return k && memoryId ? { case: k, memoryId } : undefined;
}
