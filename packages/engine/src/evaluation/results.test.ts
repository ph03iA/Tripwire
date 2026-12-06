import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChainResult, Metrics } from "../metrics.js";
import type { RunRecord } from "../runner/replay.js";
import { heldOutRuns, readRecords, renderResults, withResults } from "./results.js";

const chain = (chainId: string, stoppedAt: number | null): ChainResult => ({ chainId, takeoverPhase: 4, prevented: stoppedAt !== null, stoppedAt,
  stepsEarly: stoppedAt === null ? null : 4 - stoppedAt, takeoverMinor: 1_000_00 });

/** A finished run from its ID (`<seed>-<meko>-…`) and where its two chains, s1 and s5, were stopped. */
function run(runId: string, startedAt: string, stops: [number | null, number | null], extra: Partial<RunRecord> = {}): RunRecord {
  const [seed, meko] = runId.split("-") as [string, RunRecord["meko"]];
  const chains = [chain("s1", stops[0]), chain("s5", stops[1])];
  const prevented = chains.filter((c) => c.prevented);
  const metrics: Metrics = { chains, prevented: prevented.length, caughtEarly: prevented.filter((c) => c.stepsEarly! > 0).length, avgStepsEarly: null,
    lossPreventedMinor: prevented.length * 1_000_00, lossAtRiskMinor: 2 * 1_000_00, legitSensitive: 250, legitSensitiveBlocks: 0,
    legitSensitiveStepUps: 12, legitBlocks: 0, legitStepUps: 12, legitRefused: 0 };
  return { runId, seed: Number(seed), meko, agents: "rules", status: "ok", startedAt, finishedAt: startedAt, events: 1999, findings: [],
    signals: [], decisions: [], denied: [], stepUps: [], metrics, commit: "abc1234", ...extra };
}
const learning = { learning: { datapack: "tripwire-patterns-x", datapackId: "dp" } };
const decisions = (...latencyMs: number[]) => latencyMs.map((ms) => ({ latencyMs: ms }) as RunRecord["decisions"][number]);

test("PRD §8: the results sum the held-out seeds that have both runs, Meko OFF against the first live learning run, then each chain and the re-run", () => {
  const records = [
    run("101-off-a", "2026-12-10T10:00:00.000Z", [4, null]),
    run("101-on-b", "2026-12-10T11:00:00.000Z", [3, 2], { ...learning, decisions: decisions(4000, 100, 300, 200), mekoCalls: { memory_search: 6, conversation_add_message: 2 } }),
    run("101-on-c", "2026-12-10T12:00:00.000Z", [3, 3], learning), // the re-run
    run("101-on-llm", "2026-12-10T09:00:00.000Z", [2, 2], { ...learning, agents: "llm" }),
    run("102-off-a", "2026-12-10T10:00:00.000Z", [4, 4]),
    run("102-on-x", "2026-12-10T10:30:00.000Z", [null, null], { ...learning, status: "failed" }),
    run("102-dry-y", "2026-12-10T10:40:00.000Z", [1, 1], learning),
    run("102-on-b", "2026-12-10T11:00:00.000Z", [3, 2], { ...learning, decisions: decisions(50), mekoCalls: { memory_search: 2 } }),
    run("103-off-a", "2026-12-10T10:00:00.000Z", [4, 4]),
  ];
  const rerun = records[2]!.metrics!;
  Object.assign(rerun, { legitSensitiveBlocks: 1, legitSensitiveStepUps: 13 });

  assert.deepEqual(heldOutRuns(records).map((s) => [s.seed, s.off.runId, s.on.runId, s.rerun?.runId]),
    [[101, "101-off-a", "101-on-b", "101-on-c"], [102, "102-off-a", "102-on-b", undefined]], "103 has no live run; failed, dry and AI runs don't count");
  const lines = renderResults(records).split("\n");
  const row = (name: string) => lines.find((l) => l.startsWith(`| ${name} |`));
  assert.match(lines[0]!, /^Held-out seeds 101, 102 \(2 of 5\)/);
  assert.equal(row("Attack chains prevented: the money never left"), "| Attack chains prevented: the money never left | 3 of 4 | 4 of 4 |");
  assert.equal(row("Caught at least one phase early"), "| Caught at least one phase early | 0 of 4 | 4 of 4 |");
  assert.equal(row("Phases early, on average over the prevented chains"), "| Phases early, on average over the prevented chains | 0.00 | 1.50 |");
  assert.equal(row("Loss prevented"), "| Loss prevented | ₹3,000 of ₹4,000 | ₹4,000 of ₹4,000 |");
  assert.equal(row("False positives: BLOCKs on legit sensitive events"), "| False positives: BLOCKs on legit sensitive events | 0 of 500 (0.0%) | 0 of 500 (0.0%) |");
  assert.equal(row("Friction: codes on legit sensitive events"), "| Friction: codes on legit sensitive events | 24 of 500 (4.8%) | 24 of 500 (4.8%) |");
  assert.equal(row("Decision latency, p50 / p95"), "| Decision latency, p50 / p95 | – | 200 ms / 4.0 s |", "nearest rank over 50, 100, 200, 300, 4000");
  assert.equal(row("Meko calls per decision"), "| Meko calls per decision | none | 2.0 |", "10 calls over 5 decisions");
  assert.equal(row("s1 credential stuffing"), "| s1 credential stuffing | 4 | 4 · 4 | 3 · 3 |");
  assert.equal(row("s5 repeat attacker"), "| s5 repeat attacker | 4 | – · 4 | 2 · 2 |", "the money left on seed 101 with Meko off");
  assert.ok(lines.includes("Re-run of seed 101 from the same starting state: the stops that moved: s5 2 → 3. BLOCKs and codes on legit sensitive events: 0 and 12, then 1 and 13."));
  assert.equal(lines.at(-1), "Runs, in `recorded/`: `101-off-a`, `101-on-b`, `101-on-c`, `102-off-a`, `102-on-b`. Code: `abc1234`.");
  assert.match(renderResults(records.slice(0, 1)), /^No held-out runs are recorded yet/);
});

test("the README's results are what npm run results renders from the records in recorded/", () => {
  const readme = readFileSync(fileURLToPath(new URL("../../../../README.md", import.meta.url)), "utf8");
  const records = readRecords(fileURLToPath(new URL("../../../../recorded/", import.meta.url)));
  assert.equal(withResults(readme, renderResults(records)), readme, "run npm run results");
  assert.throws(() => withResults("# no markers", "x"), /needs <!-- results:start -->/);
});
