import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rupees } from "../agents/types.js";
import { type Metrics, percent } from "../metrics.js";
import type { RunRecord } from "../runner/replay.js";

/** PRD §8 and D5: the seeds the results are reported on, kept out of tuning. */
export const HELD_OUT = [101, 102, 103, 104, 105];
const START = "<!-- results:start -->";
const END = "<!-- results:end -->";
const SCENARIO: Record<string, string> = { s1: "credential stuffing", s2: "support-desk reset", s3: "card testing", s4: "fraud ring", s5: "repeat attacker" };

type Finished = RunRecord & { metrics: Metrics };
/** A held-out seed's runs with the rules agents: Meko OFF, its first live learning run, and a second one if any (PRD §8's re-run). */
export type SeedRuns = { seed: number; off: Finished; on: Finished; rerun?: Finished };

/** The run records in a folder; a JSON file that isn't one is left out. */
export function readRecords(dir: string): RunRecord[] {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => {
    const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as Partial<RunRecord>;
    return typeof r.runId === "string" && Array.isArray(r.decisions) ? [r as RunRecord] : [];
  });
}

const isFinished = (r: RunRecord): r is Finished => r.status === "ok" && r.metrics !== undefined;

/** The held-out seeds that have both sides: the newest OFF run, and the first live learning run, then the re-run. */
export function heldOutRuns(records: RunRecord[]): SeedRuns[] {
  const ok = records.filter(isFinished).filter((r) => r.agents === "rules").sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return HELD_OUT.flatMap((seed) => {
    const runs = ok.filter((r) => r.seed === seed);
    const off = runs.filter((r) => r.meko === "off").at(-1);
    const [on, rerun] = runs.filter((r) => r.meko === "on" && r.learning);
    return off && on ? [{ seed, off, on, ...(rerun && { rerun }) }] : [];
  });
}

/** The README's results section (DOC1): PRD §8's measures, Meko OFF against ON, summed over the held-out seeds, then each chain. */
export function renderResults(records: RunRecord[]): string {
  const seeds = heldOutRuns(records);
  if (!seeds.length) return "No held-out runs are recorded yet. The live batch on seeds 101–105 fills these tables (M6).";
  const [off, on] = [seeds.map((s) => s.off), seeds.map((s) => s.on)];
  return [
    `Held-out seeds ${seeds.map((s) => s.seed).join(", ")} (${seeds.length} of ${HELD_OUT.length}), with the rules agents and learning. Meko ON is a live run; `
      + "the definitions are in the [PRD](docs/prd.md#8-evaluation).",
    "",
    "| Measure | Meko OFF | Meko ON |",
    "| --- | --- | --- |",
    ...MEASURES.map(([name, show]) => `| ${name} | ${show(off)} | ${show(on)} |`),
    "",
    `Where each attack chain was stopped, seed by seed (${seeds.map((s) => s.seed).join(" · ")}): the phase, so lower is earlier. "–" means the money left.`,
    "",
    "| Chain | Takeover phase | Meko OFF | Meko ON |",
    "| --- | --- | --- | --- |",
    ...chainRows(seeds),
    ...rerunLines(seeds),
    "",
    provenance(seeds),
  ].join("\n");
}

/** The README with its results section replaced by `results`; the markers must already be there. */
export function withResults(readme: string, results: string): string {
  const [start, end] = [readme.indexOf(START), readme.indexOf(END)];
  if (start < 0 || end < start) throw new Error(`README.md needs ${START} and ${END} around its results`);
  return `${readme.slice(0, start + START.length)}\n${results}\n${readme.slice(end)}`;
}

const total = (side: Finished[], key: (m: Metrics) => number) => side.reduce((n, r) => n + key(r.metrics), 0);
const chainsOf = (side: Finished[]) => side.flatMap((r) => r.metrics.chains);
const ofChains = (key: (m: Metrics) => number) => (side: Finished[]) => `${total(side, key)} of ${chainsOf(side).length}`;
const ofLegit = (key: (m: Metrics) => number) => (side: Finished[]) => {
  const [n, of] = [total(side, key), total(side, (m) => m.legitSensitive)];
  return `${n} of ${of} (${percent(n, of)})`;
};

const MEASURES: [string, (side: Finished[]) => string][] = [
  ["Attack chains prevented: the money never left", ofChains((m) => m.prevented)],
  ["Caught at least one phase early", ofChains((m) => m.caughtEarly)],
  ["Phases early, on average over the prevented chains", averageEarly],
  ["Loss prevented", (s) => `${rupees(total(s, (m) => m.lossPreventedMinor))} of ${rupees(total(s, (m) => m.lossAtRiskMinor))}`],
  ["False positives: BLOCKs on legit sensitive events", ofLegit((m) => m.legitSensitiveBlocks)],
  ["Friction: codes on legit sensitive events", ofLegit((m) => m.legitSensitiveStepUps)],
  ["Decision latency, p50 / p95", latency],
  ["Meko calls per decision", mekoPerDecision],
];

function averageEarly(side: Finished[]): string {
  const early = chainsOf(side).flatMap((c) => (c.stepsEarly === null ? [] : [c.stepsEarly]));
  return early.length ? (early.reduce((a, b) => a + b, 0) / early.length).toFixed(2) : "–";
}

/** Nearest rank, as the dashboard's metrics page computes it. */
const nearestRank = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
const ms = (n: number) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`);

function latency(side: Finished[]): string {
  const all = side.flatMap((r) => r.decisions.map((d) => d.latencyMs)).sort((a, b) => a - b);
  return all.length ? `${ms(nearestRank(all, 50))} / ${ms(nearestRank(all, 95))}` : "–";
}

/** Every Meko call the runs made, retries included, over their decisions. */
function mekoPerDecision(side: Finished[]): string {
  const calls = side.reduce((n, r) => n + Object.values(r.mekoCalls ?? {}).reduce((a, b) => a + b, 0), 0);
  const decisions = side.reduce((n, r) => n + r.decisions.length, 0);
  return calls && decisions ? (calls / decisions).toFixed(1) : "none";
}

function chainRows(seeds: SeedRuns[]): string[] {
  return seeds[0]!.on.metrics.chains.map(({ chainId }) => {
    const chain = (r: Finished) => r.metrics.chains.find((c) => c.chainId === chainId);
    const phases = new Set(seeds.flatMap((s) => [chain(s.off)?.takeoverPhase, chain(s.on)?.takeoverPhase]).filter((p) => p !== undefined));
    const stops = (side: "off" | "on") => seeds.map((s) => chain(s[side])?.stoppedAt ?? "–").join(" · ");
    return `| ${chainId} ${SCENARIO[chainId.split("-")[0]!] ?? ""} | ${[...phases].join(" or ")} | ${stops("off")} | ${stops("on")} |`;
  });
}

/** PRD §8: a held-out seed run again from the same starting state, against its first live run. */
function rerunLines(seeds: SeedRuns[]): string[] {
  return seeds.flatMap(({ seed, on, rerun }) => {
    if (!rerun) return [];
    const moved = on.metrics.chains.flatMap((c) => {
      const again = rerun.metrics.chains.find((x) => x.chainId === c.chainId)?.stoppedAt ?? null;
      return again === c.stoppedAt ? [] : [`${c.chainId} ${c.stoppedAt ?? "–"} → ${again ?? "–"}`];
    });
    const legit = (m: Metrics) => `${m.legitSensitiveBlocks} and ${m.legitSensitiveStepUps}`;
    const stops = moved.length ? `the stops that moved: ${moved.join(", ")}` : `the same stop on all ${on.metrics.chains.length} chains`;
    return ["", `Re-run of seed ${seed} from the same starting state: ${stops}. BLOCKs and codes on legit sensitive events: ${legit(on.metrics)}, `
      + `then ${legit(rerun.metrics)}.`];
  });
}

/** Which runs the tables come from, all in `recorded/`, and the code they ran on (D5). */
function provenance(seeds: SeedRuns[]): string {
  const runs = seeds.flatMap((s) => [s.off, s.on, ...(s.rerun ? [s.rerun] : [])]);
  const commits = [...new Set(runs.map((r) => r.commit ?? "unknown"))].map((c) => `\`${c}\``).join(", ");
  return `Runs, in \`recorded/\`: ${runs.map((r) => `\`${r.runId}\``).join(", ")}. Code: ${commits}.`;
}
