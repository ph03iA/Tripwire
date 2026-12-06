import type { ChainResult, Decision, Metrics, RunRecord, RunSummary } from "../engine";
import { chains, type Chain } from "./chains";
import { fmtCount, fmtInr } from "./format";
import { mekoStats, type MekoStats } from "./overview";
import { patternBook } from "./patterns";
import type { RunIndex } from "./run";

/** The two runs compared (G5): the same seed and agents, with Meko and without. Either may not exist yet. */
export type Sides = { off?: RunIndex; on?: RunIndex };
export type ChainPair = { chainId: string; off?: Chain; on?: Chain };
/** One of PRD §8's measures, as the page compares it: `value` on each side, against a full bar of `of`. */
export type Measure = {
  label: string;
  note: string;
  value: (m: Metrics) => number;
  of: (m: Metrics) => number;
  show: (m: Metrics) => string; // the value as written beside its bar
  fmt: (n: number) => string; // a difference between the sides
  less?: string; // a negative difference's word, "fewer" by default
  limit?: number; // PRD §8's target, as a share of `of`
};
export type MekoUse = MekoStats & {
  shared: number;
  knowledge: number; // the searches of the policy and playbooks; the rest searched memories
  perDecision: { searches: number; returned: number; used: number };
  calls: [string, number][]; // by tool, the most first
  audit?: RunRecord["audit"];
  matched: number; // logins a learned pattern matched
};

/**
 * The run to compare with (G5): finished, the same seed and agents, on the other side of Meko. A run with Meko pairs
 * with the newest OFF run; an OFF run with the newest learning run, else the newest with Meko. Runs are newest first,
 * as the API lists them.
 */
export function pairOf(r: Pick<RunRecord, "runId" | "seed" | "agents" | "meko">, runs: RunSummary[]): RunSummary | undefined {
  const same = runs.filter((s) => s.runId !== r.runId && s.seed === r.seed && s.agents === r.agents && s.status === "ok" && s.metrics);
  if (r.meko !== "off") return same.find((s) => s.meko === "off");
  return same.find((s) => s.meko !== "off" && s.learning) ?? same.find((s) => s.meko !== "off");
}

export const sidesOf = (run: RunIndex, other?: RunIndex): Sides => (run.record.meko === "off" ? { off: run, on: other } : { off: other, on: run });

/** FIG 2's comparison: each chain of the OFF run paired with this one. None when this run is OFF itself. */
export function offBaseline(run: RunIndex, runs: RunSummary[]): Map<string, ChainResult> | undefined {
  if (run.record.meko === "off") return undefined;
  const off = pairOf(run.record, runs)?.metrics;
  return off && new Map(off.chains.map((c) => [c.chainId, c]));
}

const rate = (n: number, of: number) => `${fmtCount(n)} of ${fmtCount(of)} · ${of ? ((100 * n) / of).toFixed(1) : "0"}%`;
const mostEarly = (m: Metrics) => Math.max(0, ...m.chains.map((c) => c.takeoverPhase - 1));

/** What Meko is for: stopping more chains, sooner, and keeping the money (PRD §8). */
export const MEASURES: Measure[] = [
  { label: "Attack chains stopped", note: "the takeover payment never went through", value: (m) => m.prevented, of: (m) => m.chains.length,
    show: (m) => `${m.prevented} of ${m.chains.length}`, fmt: fmtCount },
  { label: "Stopped before the takeover step", note: "at least one phase before the payment", value: (m) => m.caughtEarly, of: (m) => m.chains.length,
    show: (m) => `${m.caughtEarly} of ${m.chains.length}`, fmt: fmtCount },
  { label: "Phases early, on average", note: "over the chains stopped; the bar ends at the most a chain allows", value: (m) => m.avgStepsEarly ?? 0,
    of: mostEarly, show: (m) => (m.avgStepsEarly ?? 0).toFixed(2), fmt: (n) => n.toFixed(2), less: "less" },
  { label: "Kept from attackers", note: "the takeover payments that never went through", value: (m) => m.lossPreventedMinor,
    of: (m) => m.lossAtRiskMinor, show: (m) => `${fmtInr(m.lossPreventedMinor)} of ${fmtInr(m.lossAtRiskMinor)}`, fmt: fmtInr, less: "less" },
];

/** What it costs customers, over legit sensitive events (PRD §8). */
export const COSTS: Measure[] = [
  { label: "BLOCKs on legit sensitive events", note: "false positives; PRD §8's target is at most 0.5%", value: (m) => m.legitSensitiveBlocks,
    of: (m) => m.legitSensitive, show: (m) => rate(m.legitSensitiveBlocks, m.legitSensitive), fmt: fmtCount, limit: 0.005 },
  { label: "One-time codes on legit sensitive events", note: "friction: asked by a STEP-UP, or at the door after a stop", value: (m) => m.legitSensitiveStepUps,
    of: (m) => m.legitSensitive, show: (m) => rate(m.legitSensitiveStepUps, m.legitSensitive), fmt: fmtCount },
];

/** The totals over every legit event, reported beside the rates (PRD §8). */
export const TOTALS: [string, (m: Metrics) => number][] = [
  ["BLOCKs on any legit event", (m) => m.legitBlocks],
  ["One-time codes on any legit event", (m) => m.legitStepUps],
  ["Legit events refused after a stop", (m) => m.legitRefused],
];

/** The difference Meko made, in words: "4 more", "₹46,170 more", "the same". */
export function difference(x: Measure, on: Metrics, off: Metrics): string {
  const d = x.value(on) - x.value(off);
  if (d === 0) return "the same";
  return `${x.fmt(Math.abs(d))} ${d > 0 ? "more" : (x.less ?? "fewer")}`;
}

/** Every chain on both sides, in the order the chains start. The stream is the same, so the chains are too. */
export function chainPairs({ off, on }: Sides): ChainPair[] {
  const [offChains, onChains] = [byId(off), byId(on)];
  return [...new Set([...onChains.keys(), ...offChains.keys()])].map((chainId) => ({ chainId, off: offChains.get(chainId), on: onChains.get(chainId) }));
}

const byId = (run?: RunIndex) => new Map((run ? chains(run) : []).map((c) => [c.chainId, c]));
const phases = (n: number) => `${n} phase${n === 1 ? "" : "s"}`;

/** What Meko changed for one chain, in words. */
export function chainDiff(off: ChainResult, on: ChainResult): string {
  if (on.prevented !== off.prevented) return on.prevented ? "stopped, not taken" : "taken, not stopped";
  if (!on.prevented) return "taken both times";
  const d = off.stoppedAt! - on.stoppedAt!;
  return d === 0 ? "the same phase" : `${phases(Math.abs(d))} ${d > 0 ? "earlier" : "later"}`;
}

/** The nearest-rank percentile: the smallest value that at least a share `p` of the values are at or below. */
export function percentile(values: number[], p: number): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

/** Decision latency (PRD §8): wall time, the decision's searches included. */
export function latency(run: RunIndex): { p50?: number; p95?: number } {
  const ms = run.record.decisions.map((d) => d.latencyMs);
  return { p50: percentile(ms, 0.5), p95: percentile(ms, 0.95) };
}

/** What went through Meko (PRD §8, "Also reported"): memories, searches, the context each decision got, calls, the R8 audit. */
export function mekoUse(run: RunIndex): MekoUse {
  const r = run.record;
  return {
    ...mekoStats(run),
    shared: r.signals.length,
    knowledge: (r.retrievals ?? []).filter((x) => x.tool === "knowledgebase_search").length,
    perDecision: perDecision(r.decisions),
    calls: Object.entries(r.mekoCalls ?? {}).sort(([, a], [, b]) => b - a),
    audit: r.audit,
    matched: (patternBook(run)?.approved ?? []).reduce((n, p) => n + p.matches.length, 0),
  };
}

function perDecision(decisions: Decision[]): MekoUse["perDecision"] {
  const each = (n: (d: Decision) => number) => decisions.reduce((sum, d) => sum + n(d), 0) / Math.max(1, decisions.length);
  const ids = (d: Decision, key: "returnedIds" | "usedIds") => d.retrievals.reduce((sum, x) => sum + x[key].length, 0);
  return { searches: each((d) => d.retrievals.length), returned: each((d) => ids(d, "returnedIds")), used: each((d) => ids(d, "usedIds")) };
}
