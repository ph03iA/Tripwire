// CLI: npm run replay -- [--seed 42] [--meko off|dry|on] [--agents rules|llm] [--learning on|off] [--out runs]
//   off  no Meko calls at all (PRD R4)
//   dry  the whole ON pipeline against an in-process stand-in for Meko: counts the calls a live run would make
//   on   the real Meko account. It runs the dry pass first and refuses to start when that estimate, with headroom,
//        breaks the per-run ceiling (PRD §9) or doesn't fit what's left of this month's quota (R7). Spends real quota.
//        Once it's over, its decisions go to the datapack's Postgres (R9), if MEKO_DATABASE_URL is set. A dry run rehearses that in process.
//   --agents llm  the AI agents (M2.5): the detection agents' models also review every event, on top of the rules, and
//        the decision agent's model decides within the guardrails. It counts the model calls first and refuses to start
//        when today's free quota can't hold them. Spends Groq and Gemini free quota.
//   --learning on (the default) a dry or ON run learns from its closed cases (M3): the analyst drafts each one's pattern,
//        with a fixed template, or with --agents llm a model. A live one first creates its own patterns datapack and
//        uploads the knowledge to it, since a learned pattern can't be deleted (PRD R5, K7).
//        off  the knowledge-only tripwire-patterns, and nothing learned: the comparison runs. OFF never learns.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { mekoConfig } from "../config.js";
import { fileFinished } from "../evaluation/rule-record.js";
import { generate } from "../generator/generate.js";
import { logCall, usedToday } from "../llm/budget.js";
import { llmClient } from "../llm/client.js";
import { DECISION_MODELS, DETECTION_MODELS, modelNamed, type ModelSpec } from "../llm/models.js";
import { freshPatternsDatapack, knowledgeDocuments, learningDatapackName, PATTERNS_DATAPACK } from "../knowledge/upload.js";
import { dryDocuments, dryMeko } from "../meko/dry.js";
import { connectMcp } from "../meko/mcp.js";
import { findDatapack, type Rest, restClient } from "../meko/rest.js";
import { formatMetrics } from "../metrics.js";
import { SIGNALS_DATAPACK } from "../signals/meko.js";
import { lockDatapack } from "../store/lock.js";
import { logUsage, overCeiling, overQuota, preflight, usageOf, usedSoFar, withHeadroom } from "./quota.js";
import type { AiRun } from "./engine.js";
import { type MekoRun, replayStream, type RunRecord, type Stream } from "./replay.js";
import { llmAnalyst } from "./analyst.js";
import { llmDecider, localKnowledge } from "./decider.js";
import { llmReviewer, type Review, silentReviewer } from "./review.js";

const { values } = parseArgs({
  options: { seed: { type: "string", default: "42" }, meko: { type: "string", default: "off" }, agents: { type: "string", default: "rules" },
    learning: { type: "string", default: "on" }, out: { type: "string" } },
});
const RUNS: Record<string, (stream: Stream, ai?: AiRun) => Promise<RunRecord>> = { off: (stream, ai) => replayStream(stream, undefined, ai), dry: dryRun, on: liveRun };
const runMode = RUNS[values.meko ?? "off"];
if (!runMode || !["rules", "llm"].includes(values.agents ?? "rules") || !["on", "off"].includes(values.learning ?? "on")) {
  console.error(`--meko must be off, dry or on, --agents rules or llm, and --learning on or off, not ${values.meko}, ${values.agents} and ${values.learning}`);
  process.exit(2);
}
const learning = values.learning !== "off";

const seed = Number(values.seed);
const stream: Stream = { seed, ...generate(seed) }; // a bad seed throws a RangeError before anything runs
const commit = commitOf(); // read before the run, so an edit made during it can't change what the record says
const record = await runMode(stream, values.agents === "llm" ? await aiRun(stream) : undefined);
if (commit) record.commit = commit;
report(record, save(record));
if (record.status === "failed") {
  console.error(`run failed: ${record.error}`);
  process.exit(1);
}
const filed = await fileFinished(record);
if (filed) console.log(filed);

function dryMode(): MekoRun {
  return { mode: "dry", mcp: dryMeko(), datapacks: { signals: "dry-signals", patterns: "dry-patterns" }, documents: dryDocuments(), wait: async () => {},
    ...(learning && { learning: { datapackName: "dry-patterns" } }) };
}

/**
 * The AI agents' models, after a check that today's free quota holds the run: a pass that calls no model counts the
 * batch reviews and the decisions with evidence first. A decision may take two calls (need_more), so it counts twice.
 */
async function aiRun(stream: Stream): Promise<AiRun> {
  const detection = DETECTION_MODELS.map(modelNamed);
  const deciding = DECISION_MODELS.map(modelNamed);
  const count = await replayStream(stream, undefined, { reviewer: silentReviewer });
  const reviews = count.reviews?.length ?? 0;
  const judgments = 2 * withEvidence(count);
  const everyModel = [...new Set([...detection, ...deciding])];
  console.log(`AI agents: about ${reviews} batch reviews and up to ${judgments} decision calls. `
    + `Requests left today: ${everyModel.map((m) => `${m.name} ${requestsLeft([m])}`).join(", ")}`);
  // shortcut: a model on both lists counts for each, so two short lists can each look sufficient; per-model accounting if that bites.
  if (requestsLeft(detection) < reviews || requestsLeft(deciding) < judgments) {
    console.error("refused: today's free quota can't hold this run's model calls.");
    process.exit(2);
  }
  const client = llmClient({ onCall: (entry) => logCall({ ...entry, source: `replay seed ${stream.seed}` }) });
  // shortcut: the analyst's calls (at most 2 a case, about 10 cases on seed 42) aren't counted above; out of quota, it hands the draft to the template.
  return { reviewer: llmReviewer({ client, models: detection }), decider: llmDecider({ client, models: deciding, knowledge: localKnowledge() }),
    analyst: llmAnalyst({ client, models: deciding }) };
}

function requestsLeft(models: ModelSpec[]): number {
  return models.reduce((n, m) => n + Math.max(0, m.limits.rpd - usedToday(m).requests), 0);
}
function withEvidence(r: RunRecord): number {
  return r.decisions.filter((d) => d.signalsUsed.length > 0).length;
}

async function dryRun(stream: Stream, ai?: AiRun): Promise<RunRecord> {
  const dry = await replayStream(stream, dryMode(), ai);
  const needs = usageOf(dry.mekoCalls ?? {});
  const used = usedSoFar();
  const over = [...overCeiling(needs), ...overQuota(used, withHeadroom(needs))];
  console.log(`dry run: a live run would make ${JSON.stringify(needs)}`);
  console.log(`  calls by tool ${JSON.stringify(dry.mekoCalls)}`);
  console.log(over.length ? `  a live run would be refused: ${over.join("; ")}` : `  it fits the per-run ceiling and what is left of the quota, with headroom (used so far ${JSON.stringify(used)})`);
  return dry;
}

async function liveRun(stream: Stream, ai?: AiRun): Promise<RunRecord> {
  const estimate = await replayStream(stream, dryMode(), ai && { reviewer: silentReviewer }); // counts Meko calls; spends no model quota
  if (estimate.status !== "ok") throw new Error(`the dry pass failed, so the live run didn't start: ${estimate.error}`);
  const usage = usageOf(estimate.mekoCalls ?? {});
  if (ai?.decider) usage.memorySearches += withEvidence(estimate); // at most one need_more search per model decision
  const needed = withHeadroom(usage);
  const refused = preflight(needed, usedSoFar());
  if (refused.length) {
    console.error(`refused before connecting (R7, PRD §9): ${refused.join("; ")}.`);
    process.exit(2);
  }
  const cfg = mekoConfig();
  const rest = restClient(cfg);
  const signals = await findDatapack(rest, SIGNALS_DATAPACK);
  const release = lockDatapack(signals, `seed ${stream.seed}`);
  try {
    const patterns = learning ? await freshPatterns(rest) : { id: await findDatapack(rest, PATTERNS_DATAPACK), name: PATTERNS_DATAPACK };
    const documents = await knowledgeDocuments(rest, patterns.id);
    return await onMeko(stream, { mode: "on", mcp: await connectMcp(cfg), datapacks: { signals, patterns: patterns.id }, documents,
      progress: (line) => console.log(`  ${line}`), ...(learning && { learning: { datapackName: patterns.name } }) }, needed, ai);
  } finally {
    release();
  }
}

/** R5: a learning run's own patterns datapack, named for when it started. */
async function freshPatterns(rest: Rest): Promise<{ id: string; name: string }> {
  const name = learningDatapackName();
  const id = await freshPatternsDatapack(rest, name);
  console.log(`learning: created ${name} and uploaded the knowledge to it`);
  return { id, name };
}

async function onMeko(stream: Stream, run: MekoRun, needed: ReturnType<typeof usageOf>, ai?: AiRun): Promise<RunRecord> {
  console.log(`live ON run, estimated with headroom at ${JSON.stringify(needed)}. One line per simulated day:`);
  const ranAt = new Date().toISOString();
  let runId = "unknown";
  try {
    const live = await replayStream(stream, run, ai);
    runId = live.runId;
    return live;
  } finally {
    logUsage({ ranAt, runId, mcp: Object.fromEntries(run.mcp.calls) }); // even for a failed run: Meko counted what was sent
    await run.mcp.close();
  }
}

/** The code a run ran on, so the held-out results can show it was frozen (D5). `-dirty` marks uncommitted edits; absent outside git. */
function commitOf(): string | undefined {
  try {
    return execFileSync("git", ["describe", "--always", "--dirty"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

function save(r: RunRecord): string {
  // npm runs this from packages/engine; resolve --out from where the user typed the command.
  const outDir = values.out ? resolve(process.env.INIT_CWD ?? process.cwd(), values.out) : fileURLToPath(new URL("../../../../runs/", import.meta.url));
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${r.runId}.json`);
  writeFileSync(file, JSON.stringify(r, null, 1) + "\n");
  return file;
}

function report(r: RunRecord, file: string) {
  const byType = new Map<string, number>();
  for (const s of r.signals) byType.set(`${s.agent}/${s.type}`, (byType.get(`${s.agent}/${s.type}`) ?? 0) + 1);
  console.log(`${r.status}: ${r.events} events, ${r.findings.length} findings, ${r.signals.length} signals → ${file}`);
  for (const [type, n] of [...byType].sort()) console.log(`  ${type.padEnd(36)} ${n}`);
  const actions = r.decisions.map((d) => d.action);
  console.log(`${r.decisions.length} decisions (${["BLOCK", "STEP_UP", "ALLOW"].map((a) => `${a} ${actions.filter((x) => x === a).length}`).join(", ")}), `
    + `refused after a stop: ${r.denied.length}`);
  reportMeko(r);
  reportLearning(r);
  reportAi(r);
  if (r.metrics) console.log(formatMetrics(r.metrics));
}

/** The llm-only lines: batch reviews by reason and model, what they added, and when the rules stood alone. */
function reportAi(r: RunRecord) {
  if (!r.reviews) return;
  const count = (key: (x: Review) => string) => JSON.stringify(Object.fromEntries(
    [...new Set(r.reviews!.map(key))].map((k) => [k, r.reviews!.filter((x) => key(x) === k).length])));
  const tokens = r.reviews.reduce((n, x) => ({ input: n.input + (x.tokens?.input ?? 0), output: n.output + (x.tokens?.output ?? 0) }), { input: 0, output: 0 });
  console.log(`AI reviews: ${r.reviews.length} batches ${count((x) => x.reason)}, by model ${count((x) => x.model ?? "none")}; `
    + `${r.reviews.reduce((n, x) => n + x.added, 0)} signals added; tokens ${tokens.input} in, ${tokens.output} out`);
  const fallbacks = r.reviews.filter((x) => x.fallback);
  if (fallbacks.length) console.log(`  ${fallbacks.length} batches kept the rules' signals only, e.g. ${fallbacks[0]!.fallback}`);
  reportDecisions(r);
}

/** Who decided, how often the model's decision differs from the rules', and the guardrails and searches behind them. */
function reportDecisions(r: RunRecord) {
  const judged = r.decisions.filter((d) => d.decidedBy);
  if (!judged.length) return;
  const by = Object.fromEntries([...new Set(judged.map((d) => d.decidedBy!))].map((m) => [m, judged.filter((d) => d.decidedBy === m).length]));
  const differ = judged.filter((d) => d.rules && d.rules.action !== d.action).length;
  console.log(`AI decisions: by ${JSON.stringify(by)}; ${differ} differ from the rules; ${judged.filter((d) => d.guardrails?.length).length} with a guardrail `
    + `or fallback; ${judged.filter((d) => d.needMore).length} asked for more evidence`);
}

/** A learning run's cases: how each closed, who drafted it, how it was reviewed, and where its artifacts are (L1–L4). */
function reportLearning(r: RunRecord) {
  if (!r.cases) return;
  const lost = r.cases.filter((c) => c.reason === "money lost").length;
  const count = (status: string) => r.cases!.filter((c) => c.status === status).length;
  const stands = (standing: string) => r.cases!.filter((c) => c.standing === standing).length;
  console.log(`learning: ${r.cases.length} cases closed (${r.cases.length - lost} at a stop, ${lost} after money left), `
    + `${r.cases.filter((c) => c.draftedBy !== "template").length} drafted by a model; drafts and reports filed as artifacts in ${r.learning?.datapack}`);
  console.log(`  patterns: ${count("approved")} approved and promoted (${stands("probation")} on probation, ${stands("proven")} proven, ${stands("retired")} retired), `
    + `${count("rejected")} rejected, ${count("draft")} waiting for a person (npm run approve)`);
  const recalls = (r.retrievals ?? []).filter((x) => x.agent !== "tripwire:decision" && x.tool === "knowledgebase_search"); // the decision agent's are for quotes
  const matched = recalls.filter((x) => x.usedIds.length).map((x) => `${x.eventId} (${x.usedIds.join(", ")})`);
  console.log(`  recall: ${recalls.length} pattern searches, ${matched.length} matched${matched.length ? `: ${matched.join("; ")}` : ""}`);
  for (const b of r.boosts ?? []) console.log(`  boost: ${b.ruleId} after the loss at ${b.lossId}, ${b.undoneBy ? `until the code passed at ${b.undoneBy}` : "still on"}`);
}

/** The ON-only lines: the R8 audit, quotes that couldn't be found, and the Meko calls. */
function reportMeko(r: RunRecord) {
  if (r.audit) console.log(r.audit.passed ? `hygiene audit passed: kept ${r.audit.kept} signals, deleted ${r.audit.deleted} other memories`
    : `hygiene audit FAILED: ${r.audit.error}`);
  const unquoted = r.decisions.filter((d) => d.missingQuotes?.length).length;
  if (unquoted) console.log(`${unquoted} STEP-UPs or BLOCKs are missing a required playbook or policy passage (see missingQuotes)`);
  if (r.mekoCalls) console.log(`Meko calls ${JSON.stringify(r.mekoCalls)}; case conversations ${Object.keys(r.conversations?.cases ?? {}).length}`);
}
