import type { Action, AgentName, ChainResult, Decision, Metrics, RunRecord, RunSummary } from "../engine";
import { AGENTS, fmtCount, fmtInr } from "./format";
import type { RepeatStory } from "./repeat";
import type { RunIndex } from "./run";

// The engine's policy lines (agents/decision.ts: BLOCK_AT, STEP_UP_AT); model.test.ts checks they still match.
export const BLOCK_AT = 0.8;
export const STEP_UP_AT = 0.5;

export type AgentStat = { agent: AgentName; shared: number; rules: { ruleId: string; n: number }[] };
export type MekoStats = { memories: number; searches: number; patterns: number };

/** What each agent shared in the run, and its busiest rules first. */
export function agentStats(run: RunIndex): AgentStat[] {
  return AGENTS.map((agent) => {
    const counts = new Map<string, number>();
    for (const s of run.record.signals) if (s.agent === agent) counts.set(s.ruleId, (counts.get(s.ruleId) ?? 0) + 1);
    const rules = [...counts].map(([ruleId, n]) => ({ ruleId, n })).sort((a, b) => b.n - a.n || a.ruleId.localeCompare(b.ruleId));
    return { agent, shared: rules.reduce((sum, r) => sum + r.n, 0), rules };
  });
}

export function actionCounts(run: RunIndex): Record<Action, number> {
  const counts: Record<Action, number> = { ALLOW: 0, STEP_UP: 0, BLOCK: 0 };
  for (const d of run.record.decisions) counts[d.action]++;
  return counts;
}

/** What went through Meko: signals saved as memories, searches, and approved patterns. All zero in OFF mode. */
export function mekoStats(run: RunIndex): MekoStats {
  const r = run.record;
  return {
    memories: r.signals.filter((s) => s.memoryId).length,
    searches: r.retrievals?.length ?? 0,
    patterns: (r.cases ?? []).filter((k) => k.status === "approved").length,
  };
}

/** The decision the homepage features: where a learned pattern stopped the repeat attacker, else the riskiest BLOCK. */
export function featuredDecision(run: RunIndex, story?: RepeatStory): Decision | undefined {
  if (story?.match.decision) return story.match.decision;
  const ranked = [...run.record.decisions].sort((a, b) => b.risk - a.risk || a.ts.localeCompare(b.ts));
  return ranked.find((d) => d.action === "BLOCK") ?? ranked[0];
}

/** The OFF run of the same seed and agents, to compare each chain with (G5). None when this run is OFF itself. */
export function offBaseline(run: RunIndex, runs: RunSummary[]): Map<string, ChainResult> | undefined {
  const r = run.record;
  if (r.meko === "off") return undefined;
  const off = runs.find((s) => s.meko === "off" && s.seed === r.seed && s.agents === r.agents && s.status === "ok" && s.metrics);
  return off?.metrics && new Map(off.metrics.chains.map((c) => [c.chainId, c]));
}

const count = (n: number, word: string) => `${fmtCount(n)} ${word}${n === 1 ? "" : "s"}`;

const MEKO_FACT: Record<RunRecord["meko"], (s: MekoStats) => string> = {
  off: () => "Meko off: each agent alone",
  dry: (s) => `${fmtCount(s.searches)} memory searches, in process`,
  on: (s) => `${fmtCount(s.searches)} Meko searches`,
};

/** The numbers strip: what this run did, in its own mode's terms. */
export function runFacts(run: RunIndex): string[] {
  const r = run.record;
  const meko = mekoStats(run);
  const days = Math.max(1, Math.round((run.end - run.start) / 86_400_000));
  return [
    ...(r.metrics ? chainFacts(r.metrics) : []),
    `${fmtCount(r.signals.length)} signals shared`,
    MEKO_FACT[r.meko](meko),
    ...(r.cases ? [`${count(meko.patterns, "learned pattern")} approved`] : []),
    `${fmtCount(run.events.length)} events · ${fmtCount(run.account.size)} accounts · ${days} days`,
    "$0 to run",
  ];
}

function chainFacts(m: Metrics): string[] {
  return [
    `${m.prevented} of ${m.chains.length} attack chains stopped`,
    `${m.caughtEarly} before the takeover step`,
    ...(m.avgStepsEarly === null ? [] : [`${m.avgStepsEarly.toFixed(1)} phases early on average`]),
    `${fmtInr(m.lossPreventedMinor)} kept from attackers`,
    `${count(m.legitBlocks, "legit event")} blocked`,
  ];
}
