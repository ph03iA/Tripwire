import type { ChainResult, Label, ScenarioId, TripwireEvent } from "../engine";
import { kindLabel } from "./format";
import { groupBy, isRefused, type RunIndex } from "./run";

/** A phase of an attack chain: went through, where the chain was stopped, refused after the stop, or the takeover that went through. */
export type StepState = "through" | "stopped" | "refused" | "taken";
export type ChainStep = {
  step: number;
  label: string; // the victim's events in the phase: "failed login ×2", "email change"
  eventIds: string[];
  state: StepState;
  probes: number; // the attacker's tries on other accounts in the phase (a spray)
  probeAccounts: number;
};
export type Chain = {
  chainId: string;
  scenario: ScenarioId;
  victim: string;
  result: ChainResult;
  steps: ChainStep[];
  stopEventId?: string; // the victim's first refused event: where the metrics say the chain stopped
};

export const SCENARIO_NAME: Record<ScenarioId, string> = {
  normal: "Normal traffic",
  s1_cred_stuffing: "Credential stuffing",
  s2_support_reset: "Support-desk takeover",
  s3_card_testing: "Card testing",
  s4_fraud_ring: "Fraud ring",
  s5_repeat_attacker: "The attacker returns",
  s6_traveler: "A customer travels",
};

/** Every attack chain the run scored, phase by phase (ground truth from the labels, refusals from the run). */
export function chains(run: RunIndex): Chain[] {
  const attack = [...run.label.values()].filter((l) => l.attack && l.chainId);
  const byChain = groupBy(attack, (l) => l.chainId!);
  return (run.record.metrics?.chains ?? []).map((result) => chainOf(run, result, byChain.get(result.chainId) ?? []));
}

function chainOf(run: RunIndex, result: ChainResult, labels: Label[]): Chain {
  const time = (l: Label) => run.event.get(l.eventId)?.ts ?? "";
  const victim = labels.filter((l) => l.role === "victim").sort((a, b) => time(a).localeCompare(time(b)));
  const stop = result.prevented ? victim.find((l) => isRefused(run, l.eventId)) : undefined;
  const steps = [...groupBy(labels, (l) => l.step ?? 0)].sort(([a], [b]) => a - b).map(([step, ls]) => stepOf(run, result, step, ls));
  return {
    chainId: result.chainId,
    scenario: labels[0]?.scenario ?? "normal",
    victim: run.event.get(victim[0]?.eventId ?? "")?.accountId ?? "",
    result,
    steps,
    ...(stop ? { stopEventId: stop.eventId } : {}),
  };
}

function stepOf(run: RunIndex, result: ChainResult, step: number, labels: Label[]): ChainStep {
  const eventsOf = (role: Label["role"]) => labels.filter((l) => l.role === role).map((l) => run.event.get(l.eventId)!);
  const [victim, probes] = [eventsOf("victim"), eventsOf("probe")];
  return {
    step,
    label: summarize(victim),
    eventIds: victim.map((e) => e.id),
    state: stateOf(result, step),
    probes: probes.length,
    probeAccounts: new Set(probes.map((e) => e.accountId)).size,
  };
}

function stateOf(r: ChainResult, step: number): StepState {
  if (!r.prevented) return step === r.takeoverPhase ? "taken" : "through";
  if (step < r.stoppedAt!) return "through";
  return step === r.stoppedAt ? "stopped" : "refused";
}

/** "failed login ×2 + login" */
export function summarize(events: TripwireEvent[]): string {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(kindLabel(e), (counts.get(kindLabel(e)) ?? 0) + 1);
  return [...counts].map(([kind, n]) => (n > 1 ? `${kind} ×${n}` : kind)).join(" + ");
}
