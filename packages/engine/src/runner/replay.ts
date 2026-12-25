import { type Action, boostsBehind, decide, policyRule, triggerOf, type Trigger, type Verdict, type Weighed } from "../agents/decision.js";
import { agentBatch, type AgentBatch, type Closer } from "../agents/batch.js";
import { guarded, keyOf } from "../agents/judgment.js";
import { AGENTS, agentsFor, detect, OWNER, toSignals } from "../agents/index.js";
import { aiSignals, type ReviewInput, reviewPrompt } from "../agents/review.js";
import { type Agent, type AgentContext, type Finding, hasClient } from "../agents/types.js";
import { generate } from "../generator/generate.js";
import type { Mcp } from "../meko/mcp.js";
import type { TokenUsage } from "../llm/client.js";
import type { Wait } from "../meko/retry.js";
import { type Metrics, scoreRun } from "../metrics.js";
import { isRelevant, localSignals, type SignalStore } from "../signals/local.js";
import { mekoSignals, type Retrieval } from "../signals/meko.js";
import { openStore, type EventStore } from "../store/store.js";
import type { AccountProfile, AgentName, Label, RiskSignal, StepUpResultEvent, TripwireEvent } from "../types.js";
import { type Analyst, templateAnalyst } from "./analyst.js";
import { type Boost, type Boosts, noBoosts, ruleBoosts } from "./boosts.js";
import { type Case, type Cases, caseTracker, noCases } from "./cases.js";
import { type Denial, type Locks, locks, otpPasses } from "./outcomes.js";
import type { Decider } from "./decider.js";
import { approvePattern } from "./promote.js";
import type { Review, Reviewer } from "./review.js";
import { type Conversations, type KnowledgeDocuments, noTrace, openTrace, type Quote, type Trace } from "./trace.js";

export type RunFinding = Finding & { agent: AgentName; eventId: string };

/** What became of a reviewed event: allowed, through or stopped at its step-up, or blocked. */
export type Outcome = "allowed" | "passed" | "failed" | "blocked";

/** One decision and why (PRD C3). OFF mode has no quotes, retrievals or trace. */
export type Decision = {
  eventId: string;
  accountId: string;
  ts: string;
  trigger: Trigger;
  action: Action;
  risk: number;
  capped: boolean;
  signalsUsed: string[]; // "<eventId>/<ruleId>" of the strongest signal of each type
  boosted?: Record<string, number>; // those of a rule a loss had boosted (L7), with the score they were weighed at
  rulesApplied: string[]; // the rules behind those signals, then the policy rule
  reasoning: string;
  quotes: Quote[]; // the playbook and policy passages, on a STEP-UP or BLOCK (C3)
  missingQuotes?: ("playbook" | "policy")[]; // a required passage that no search returned from its document
  retrievals: Retrieval[]; // every Meko search made for the event
  conversationId?: string; // the account's case, which holds the trace turn (C4)
  outcome: Outcome;
  recovery?: { eventId: string; passed: boolean }; // a BLOCK's: the code its device got when it came back (R2). Passed, the block was a mistake
  latencyMs: number; // wall time, searches included; reported only: no decision reads the clock
  // llm mode (M2.5): who decided, what the rules alone decided, and every guardrail or fallback that shaped it.
  decidedBy?: string; // the model, or "rules" when no model decided (the reason is in guardrails)
  rules?: { action: Action; risk: number };
  guardrails?: string[];
  needMore?: { entity: string; found: number }; // the one extra search the model asked for, and how many signals it added
  modelCalls?: number;
  tokens?: TokenUsage;
};

export type RunRecord = {
  runId: string;
  seed: number;
  meko: "off" | "dry" | "on";
  agents: "rules" | "llm"; // llm: the detection agents' models also review every event, on top of the rules (M2.5)
  status: "ok" | "failed";
  error?: string;
  startedAt: string;
  finishedAt: string;
  events: number; // stream events handled before the run ended: stored, or refused after a stop
  findings: RunFinding[]; // every finding on a stored event, shared or not
  signals: RiskSignal[]; // the shared ones (score ≥ 0.4)
  decisions: Decision[];
  denied: Denial[]; // refused after a stop (R2): never scored or stored
  stepUps: StepUpResultEvent[]; // the runner's answer to each one-time code (R3): every STEP-UP's, and each asked at the door after a stop (R2)
  metrics?: Metrics; // only on a run that finished
  audit?: Audit; // R8, on every ON or dry run, failed ones included
  conversations?: Conversations;
  learning?: { datapack: string; datapackId: string }; // a learning run's own patterns datapack (R5)
  cases?: Case[]; // a learning run's closed cases: each one's draft, its review, and its artifacts' hashes (L1–L4)
  boosts?: Boost[]; // a learning run's rules boosted after a loss, and the passed code that undid each boost (L7)
  retrievals?: Retrieval[]; // every Meko search of the run, including those for events without a decision (C5)
  mekoCalls?: Record<string, number>; // attempts by tool, retries included, for the quota ledger (R7)
  reviews?: Review[]; // llm mode: every batch the agents' models reviewed, who answered, and what it added
  commit?: string; // the code the CLI ran, from git describe (D5)
};

/** Whether the R8 audit passed: what it kept and deleted, or why it couldn't vouch for the datapack. */
export type Audit = { passed: true; kept: number; deleted: number } | { passed: false; error: string };

/** How an ON run reaches Meko; a dry run gets the in-process stand-in (meko/dry.ts). */
export type MekoRun = {
  mode: "dry" | "on";
  mcp: Mcp;
  datapacks: { signals: string; patterns: string };
  documents: KnowledgeDocuments; // the uploaded policy and playbooks, which every quote must come from
  learning?: { datapackName: string }; // learn from closed cases into datapacks.patterns, made for this run (R5)
  wait?: Wait;
  now?: () => number;
  progress?: (line: string) => void;
};

type Staged = { findings: RunFinding[]; signals: RiskSignal[] };
type World = {
  ctx: AgentContext;
  signals: SignalStore;
  store: EventStore;
  locks: Locks;
  trace: Trace;
  cases: Cases;
  boosts: Boosts;
  label(id: string): Label;
  record: RunRecord;
  seq: number;
  ai?: AiWorld;
};
/** llm mode: how the agents' models are asked. Without an analyst, a learning run drafts with the template. */
export type AiRun = { reviewer: Reviewer; decider?: Decider; analyst?: Analyst };
type AiWorld = AiRun & { batches: Map<string, AgentBatch>; uaShare: AgentContext["uaShare"] };
export type Stream = { seed: number; events: TripwireEvent[]; labels: Label[]; accounts: AccountProfile[] };

/**
 * Replays a seeded stream (PRD R1, R4, R6): the detection agents, the decision agent, and the world's answer to each
 * decision (R2, R3). OFF mode makes no Meko calls; with `meko`, signals, traces and the ledger go through Meko. For each event the agents run first and the event is stored after, so no agent
 * can see the present or the future. Any error stops the run and is recorded, never swallowed: a partial run must not
 * pass for a complete one.
 */
export const replay = (seed: number) => replayStream({ seed, ...generate(seed) });

export async function replayStream({ seed, events, labels, accounts }: Stream, meko?: MekoRun, ai?: AiRun): Promise<RunRecord> {
  const record = newRecord(seed, meko?.mode ?? "off", ai);
  let store: EventStore | undefined;
  let session: Session | undefined;
  try {
    assertInTimeOrder(events);
    const label = labelLookup(labels, events);
    const profile = profileLookup(accounts, events);
    session = await sessionFor(meko, record.runId);
    store = await openStore();
    const world = newWorld({ store, session, profile, label, record, uaShare: browserShares(accounts) }, ai);
    world.cases = casesFor(world, meko, ai);
    for (const e of events) {
      await replayEvent(e, world);
      record.events++;
    }
    if (world.ai) await flushBatches(world, world.ai);
    await world.cases.due(); // the losses the world reports after the stream ends
    record.metrics = scoreRun({ decisions: record.decisions, coded: codedIds(record), refused: refusedIds(record) }, events, labels);
  } catch (err) {
    fail(record, err);
  } finally {
    await auditInto(record, session);
    await store?.close().catch((err: unknown) => fail(record, err));
    if (meko) Object.assign(record, mekoFields(meko, session));
    record.finishedAt = new Date().toISOString();
  }
  return record;
}

/** What an ON or dry run adds to its record: the conversations, every search, the Meko calls, and a learning run's datapack. */
function mekoFields(meko: MekoRun, session: Session | undefined): Partial<RunRecord> {
  return { conversations: session?.trace.conversations(), retrievals: session?.trace.retrievals(), mekoCalls: Object.fromEntries(meko.mcp.calls),
    ...(meko.learning && { learning: { datapack: meko.learning.datapackName, datapackId: meko.datapacks.patterns } }) };
}

type Parts = { store: EventStore; session: Session; profile: AgentContext["profile"]; label: World["label"]; record: RunRecord; uaShare: AgentContext["uaShare"] };

/** In llm mode each detection agent gets an empty batch for its model to review. */
function newWorld({ store, session, profile, label, record, uaShare }: Parts, ai: AiRun | undefined): World {
  return { ctx: { history: store, profile, uaShare }, signals: session.signals, store, locks: locks(profile), trace: session.trace, cases: noCases,
    boosts: noBoosts, label, record, seq: 0, ...(ai && { ai: { ...ai, batches: new Map(AGENTS.map((a) => [a.name, agentBatch()])), uaShare } }) };
}

/**
 * A learning run (R5) closes cases, and the analyst drafts each one's pattern into the run's patterns datapack (L1, L2).
 * An approved pattern is promoted there (L3, L4). A reported loss also boosts the rules that saw it coming (L7).
 */
function casesFor(w: World, meko: MekoRun | undefined, ai: AiRun | undefined): Cases {
  if (!meko?.learning) return noCases;
  const known = { share: w.ctx.uaShare, device: (acc: string, dev: string) => w.ctx.profile(acc)?.knownDevices.some((d) => d.id === dev) === true };
  const approve = (accountId: string, text: string) =>
    approvePattern(meko.mcp, { datapackId: meko.datapacks.patterns, runId: w.record.runId, accountId, text, wait: meko.wait });
  const boosts = ruleBoosts(meko.progress);
  const signalsOn = (events: TripwireEvent[]) => w.record.signals.filter((s) => events.some((e) => e.id === s.eventId));
  const tracker = caseTracker({ analyst: ai?.analyst ?? templateAnalyst, file: w.trace.artifact, approve, search: w.trace.patterns, known,
    code: (id) => codeAnswer(w.record, id), reportsLoss: (e) => w.label(e.id).takeoverStep === true,
    missed: (e, events, at) => boosts.add(e.id, at, signalsOn(events)), progress: meko.progress });
  w.boosts = boosts;
  Object.assign(w.record, { cases: tracker.cases, boosts: boosts.boosts });
  return tracker;
}

function newRecord(seed: number, mode: RunRecord["meko"], ai: AiRun | undefined): RunRecord {
  const startedAt = new Date().toISOString(); // wall clock for the record only; decisions use event time
  const agents = ai ? "llm" : "rules";
  return { runId: `${seed}-${mode}${ai ? "-llm" : ""}-${startedAt.replace(/[:.]/g, "-")}`, seed, meko: mode, agents, status: "ok", startedAt,
    finishedAt: startedAt, events: 0, findings: [], signals: [], decisions: [], denied: [], stepUps: [], ...(ai && { reviews: [] }) };
}

type Session = { trace: Trace; signals: SignalStore; finish(): Promise<{ kept: number; deleted: number } | undefined> };

/**
 * R8: the audit runs after a failed run too, so nothing Meko mined from its turns stays behind. A failed run keeps its
 * first error, and the record says whether the cleanup worked.
 */
async function auditInto(record: RunRecord, session: Session | undefined) {
  try {
    const audit = await session?.finish();
    if (audit) record.audit = { passed: true, ...audit };
  } catch (err) {
    record.audit = { passed: false, error: err instanceof Error ? err.message : String(err) };
    fail(record, err);
  }
}

/** OFF mode keeps signals in process and traces nothing; ON and dry runs go through Meko, then end with the R8 audit. */
async function sessionFor(meko: MekoRun | undefined, runId: string): Promise<Session> {
  if (!meko) return { trace: noTrace, signals: localSignals(), finish: async () => undefined };
  const trace = await openTrace({ ...meko, runId });
  const signals = mekoSignals({ mcp: meko.mcp, datapackId: meko.datapacks.signals, run: trace.run, aiSignals: trace.aiSignals, caseFor: trace.caseFor, log: trace.log,
    wait: meko.wait, now: meko.now });
  return { trace, signals, finish: () => trace.finish(signals.trusted) };
}

async function replayEvent(e: TripwireEvent, w: World) {
  await w.cases.due(e.ts);
  const denial = await atTheDoor(e, w);
  if (denial) {
    w.record.denied.push(denial); // refused at the door, so no agent sees it and it isn't stored
    await w.trace.ledger(e.ts, ledgerLine(e, `REFUSED by ${denial.rule} after ${denial.stopEventId}`));
    return w.cases.settled(e, { stored: false, stopped: denial.rule !== "lock.device" }); // it failed its code at the door
  }
  const staged = await detectAll(e, w.ctx, w.signals);
  await addPatternMatch(e, staged, w.cases);
  await w.store.insert(e, w.seq++); // if this fails, nothing from the event reaches the record or the signal store
  await publish(staged, w.signals, w.record);
  const added = w.ai ? await reviewBatches(e, staged, w, w.ai) : [];
  const outcome = await review(e, [...staged.signals, ...added.filter((s) => s.eventId === e.id)], w, added);
  await w.cases.settled(e, { stored: true, stopped: outcome === "blocked" || outcome === "failed" });
}

/**
 * What an earlier stop does to the event (R2): nothing, a refusal, or a one-time code first. The owner passes, and the
 * event goes on; an attacker fails, which is a stop, and the event is refused.
 */
async function atTheDoor(e: TripwireEvent, w: World): Promise<Denial | null> {
  const denial = w.locks.deny(e) ?? w.locks.challenge(e);
  if (!denial || denial.rule === "lock.device") return denial;
  const passed = await sendCode(e, w);
  await w.trace.ledger(e.ts, ledgerLine(e, `STEP-UP by ${denial.rule} after ${denial.stopEventId}: code ${passed ? "passed" : "failed"}`));
  if (!passed) w.locks.stop(e, "failed");
  if (denial.rule === "lock.recovery") await answerBlock(denial.stopEventId, e, passed, w);
  return passed ? null : denial;
}

/** A recovery code says whether an earlier BLOCK was right, to its decision and to the case it closed. */
async function answerBlock(blockedId: string, e: TripwireEvent, passed: boolean, w: World) {
  w.record.decisions.find((d) => d.eventId === blockedId)!.recovery = { eventId: e.id, passed };
  await w.cases.recovered(blockedId, e);
}

/** Every agent that sees the event, against signals from earlier events only. */
async function detectAll(e: TripwireEvent, ctx: AgentContext, signals: SignalStore): Promise<Staged> {
  const staged: Staged = { findings: [], signals: [] };
  for (const agent of agentsFor(e)) {
    const findings = await detect(agent, e, ctx, signals.recall);
    staged.findings.push(...findings.map((f) => ({ ...f, agent: agent.name, eventId: e.id })));
    staged.signals.push(...toSignals(agent.name, e, findings));
  }
  return staged;
}

/** A6: in a learning run, an agent's match of a pattern the run approved, shared like any of its signals. */
async function addPatternMatch(e: TripwireEvent, staged: Staged, cases: Cases) {
  const found = await cases.recall(e);
  if (!found) return;
  staged.findings.push({ ...found, eventId: e.id });
  staged.signals.push(...toSignals(found.agent, e, [found]));
}

async function publish(staged: Staged, signals: SignalStore, record: RunRecord) {
  for (const s of staged.signals) await signals.write(s);
  record.findings.push(...staged.findings);
  record.signals.push(...staged.signals);
}

/**
 * llm mode (M2.5): the event joins the batch of every agent that saw it, and a batch that can't wait is reviewed now,
 * before the event's decision. Returns the signals the models added, which that decision sees at once.
 */
async function reviewBatches(e: TripwireEvent, staged: Staged, w: World, ai: AiWorld): Promise<RiskSignal[]> {
  const context = await decisionContext(e, staged.signals, w);
  const added: RiskSignal[] = [];
  for (const agent of agentsFor(e)) {
    const batch = ai.batches.get(agent.name)!;
    batch.add(e, staged.findings.filter((f) => f.agent === agent.name));
    const reason = batch.closer(e, context.withEvidence);
    if (reason) added.push(...(await reviewBatch(agent, reason, e.id, reason === "decision" ? context.recalled : [], w, ai)));
  }
  return added;
}

/** Whether the event will get a decision with evidence, and the earlier signals it sees: the search its decision reuses. */
async function decisionContext(e: TripwireEvent, onEvent: RiskSignal[], w: World): Promise<{ withEvidence: boolean; recalled: RiskSignal[] }> {
  const owner = OWNER[e.kind];
  const visible = owner ? onEvent.filter((s) => w.signals.sees(owner, s)) : [];
  if (!owner || !triggerOf(e, visible)) return { withEvidence: false, recalled: [] };
  const recalled = (await w.signals.forDecision(owner, e)).filter(w.cases.counts);
  return { withEvidence: visible.length + recalled.length > 0, recalled };
}

/** One model review of an agent's waiting batch. What it adds goes out like any signal; the rules' signals are untouched. */
async function reviewBatch(agent: Agent, reason: Closer, closedBy: string, recalled: RiskSignal[], w: World, ai: AiWorld): Promise<RiskSignal[]> {
  const input: ReviewInput = { agent, ...ai.batches.get(agent.name)!.take(ai.uaShare), recalled };
  const prompt = reviewPrompt(input);
  const { proposed, ...answered } = await ai.reviewer(input);
  const added = aiSignals(agent.name, proposed, input.events, w.record.signals);
  for (const s of added) await w.signals.write(s);
  w.record.signals.push(...added);
  w.record.reviews!.push({ agent: agent.name, reason, closedBy, events: input.events.length, promptChars: prompt.system.length + prompt.user.length,
    ...answered, proposed: proposed.length, added: added.length });
  return added;
}

/** The end of the stream: every batch still waiting is reviewed, so every event an agent saw gets its model's review. */
async function flushBatches(w: World, ai: AiWorld) {
  for (const agent of AGENTS) if (ai.batches.get(agent.name)!.size() > 0) await reviewBatch(agent, "end", "end of stream", [], w, ai);
}

/**
 * The decision agent on a stored event (PRD C1–C3), then the world's answer (R2, R3). It sees what its mode allows:
 * in OFF mode only the signals of the agent that owns the event, from earlier events and from this one. A STEP-UP or
 * BLOCK gets its own trace turn (C4); every other event goes into the day's allow ledger (C5).
 */
async function review(e: TripwireEvent, onEvent: RiskSignal[], w: World, batchAdded: RiskSignal[] = []): Promise<Outcome | undefined> {
  const owner = OWNER[e.kind];
  const visible = owner ? onEvent.filter((s) => w.signals.sees(owner, s)) : [];
  const trigger = owner && triggerOf(e, visible);
  if (!owner || !trigger) {
    await w.trace.ledger(e.ts, ledgerLine(e, "ALLOW unreviewed", onEvent, w.trace.retrievalsFor(e.id)));
    return undefined;
  }
  const t0 = performance.now();
  const { verdict, how, weighed } = await judge(e, owner, await decisionSignals(e, owner, visible, batchAdded, w), w);
  const { quotes, missing } = verdict.action === "ALLOW" ? { quotes: [], missing: [] } : await w.trace.quotes(e, verdict);
  const latencyMs = Math.round(performance.now() - t0);
  const outcome = await settle(e, verdict.action, w);
  if (outcome === "passed") w.boosts.undo(boostsBehind(verdict, e, weighed, w.ctx.profile(e.accountId)), e.id);
  const decision: Decision = { eventId: e.id, accountId: e.accountId, ts: e.ts, trigger, action: verdict.action, risk: verdict.risk,
    capped: verdict.capped, signalsUsed: verdict.used.map(keyOf), ...boostedIn(verdict), rulesApplied: rulesOf(verdict),
    reasoning: verdict.reasoning, quotes, ...(missing.length ? { missingQuotes: missing } : {}), retrievals: w.trace.retrievalsFor(e.id),
    conversationId: w.trace.caseOf(e.accountId), outcome, latencyMs, ...how };
  w.record.decisions.push(decision);
  if (decision.action === "ALLOW") {
    await w.trace.ledger(e.ts, ledgerLine(e, `ALLOW reviewed (${trigger}), risk ${verdict.risk.toFixed(2)}`, verdict.used, decision.retrievals));
    return outcome;
  }
  await w.trace.flagged({ eventId: e.id, action: decision.action, outcome, reasoning: decision.reasoning, record: decision,
    ...weighedBy(how) }, e.accountId);
  return outcome;
}

/** The model that decided, for the trace turn's plan; nothing when the rules did. */
const weighedBy = (how: How) => (how.decidedBy && how.decidedBy !== "rules" ? { weighedBy: how.decidedBy } : {});

/** For the record: the boosted signals behind a verdict, with the scores they were weighed at (L7). */
function boostedIn(v: Verdict): Pick<Decision, "boosted"> {
  const boosted = v.used.filter((s) => s.base !== undefined);
  return boosted.length ? { boosted: Object.fromEntries(boosted.map((s) => [keyOf(s), s.score])) } : {};
}

type How = Pick<Decision, "decidedBy" | "rules" | "guardrails" | "needMore" | "modelCalls" | "tokens">;
/** A verdict, how it came about, and every signal it was made on. */
type Judged = { verdict: Verdict; how: How; weighed: Weighed[] };

/**
 * Rules mode: the rules decide (C2). llm mode: the decision agent's model decides within the guardrails, and the
 * rules decide when there's no evidence to weigh or no model gave a valid answer. Either way the record keeps the
 * rules' own decision beside it.
 */
async function judge(e: TripwireEvent, owner: AgentName, signals: Weighed[], w: World): Promise<Judged> {
  const [profile, passedAt] = [w.ctx.profile(e.accountId), w.locks.passedAt(e)];
  const rules: Judged = { verdict: decide(e, signals, profile, passedAt), how: {}, weighed: signals };
  if (!w.ai?.decider) return rules;
  const base: How = { rules: { action: rules.verdict.action, risk: rules.verdict.risk } };
  if (signals.length === 0) return { ...rules, how: { ...base, decidedBy: "rules", guardrails: ["no evidence: allowed without a model call"] } };
  const deviceFirstUsed = hasClient(e) ? await w.ctx.history.deviceFirstUsed(e.accountId, e.deviceId) : null;
  const r = await w.ai.decider({ event: e, signals, profile, deviceFirstUsed }, async (entity) => weigh(await w.signals.lookup(owner, e, entity), w));
  const asked: How = { ...base, modelCalls: r.calls, ...(r.tokens && { tokens: r.tokens }), ...(r.needMore && { needMore: r.needMore }) };
  if (!r.judgment) return { ...rules, how: { ...asked, decidedBy: "rules", guardrails: [r.fallback ?? "no judgment"] } };
  const verdict = guarded(r.judgment, e, r.signals, profile, passedAt);
  return { verdict, how: { ...asked, decidedBy: r.model, ...guardrailOn(r.judgment.action, verdict) }, weighed: r.signals };
}

/** What learning does to the signals a decision weighs: a retired pattern's matches no longer count (L6), and a loss boosts its rules (L7). */
const weigh = (signals: RiskSignal[], w: World): Weighed[] => signals.filter(w.cases.counts).map(w.boosts.weigh);

/** What code did to the model's answer, for the record: a cap lowered it, the floor raised it, or nothing. */
function guardrailOn(want: Action, v: Verdict): Pick<How, "guardrails"> {
  if (!v.cap && !v.floor) return {};
  const name = (a: Action) => a.replace("_", "-");
  return { guardrails: [`${name(want)} ${v.floor ? "raised" : "lowered"} to ${name(v.action)}: ${policyRule(v)}`] };
}

/**
 * What the decision weighs: the earlier signals it may see, the signals on the event, and what a batch review just
 * added about related events, which a search made before the review couldn't return. Each signal counts once.
 */
async function decisionSignals(e: TripwireEvent, owner: AgentName, visible: RiskSignal[], batchAdded: RiskSignal[], w: World): Promise<Weighed[]> {
  const fresh = batchAdded.filter((s) => s.eventId !== e.id && isRelevant(s, e) && w.signals.sees(owner, s));
  const all = weigh([...(await w.signals.forDecision(owner, e)), ...visible, ...fresh], w);
  return [...new Map(all.map((s) => [keyOf(s), s])).values()]; // OFF mode's own store already holds the fresh ones
}

/**
 * One allow-ledger line (PRD C5): UTC time, event, account and kind, what happened, then the signals and each search
 * behind it, with what it returned and which memories it used. The run record holds every search in full.
 */
function ledgerLine(e: TripwireEvent, what: string, signals: RiskSignal[] = [], searches: Retrieval[] = []): string {
  const behind = signals.length ? ` | signals ${signals.map((s) => `${s.ruleId} ${s.score}`).join(", ")}` : "";
  const looked = searches.map((r) => ` | ${searchLine(r)}`).join("");
  return `${e.ts.slice(11, 16)} ${e.id} ${e.accountId} ${e.kind} ${what}${behind}${looked}`;
}

function searchLine(r: Retrieval): string {
  const used = r.usedIds.length ? ` (${r.usedIds.join(" ")})` : "";
  const late = r.timedOut?.length ? `, ${r.timedOut.length} fresh signal(s) still missing` : "";
  return `${r.tool} returned ${r.returnedIds.length}, used ${r.usedIds.length}${used}${late}`;
}

const rulesOf = (v: Verdict) => [...v.used.map((s) => s.ruleId), policyRule(v)];

/** A BLOCK stops. A STEP-UP sends a code to the registered phone, and a failed one stops. */
async function settle(e: TripwireEvent, action: Action, w: World): Promise<Outcome> {
  if (action === "ALLOW") return "allowed";
  if (action === "BLOCK") return stop(e, w, "blocked");
  return (await sendCode(e, w)) ? "passed" : stop(e, w, "failed");
}

/**
 * A one-time code to the registered phone: the runner answers for whoever holds it (R3), and a pass verifies the
 * device on the account (R2). One code per event: a STEP-UP on an event that passed its code at the door is answered by it.
 */
async function sendCode(e: TripwireEvent, w: World): Promise<boolean> {
  const sent = codeAnswer(w.record, e.id);
  if (sent !== undefined) return sent;
  const result: StepUpResultEvent = { id: codeId(e.id), ts: e.ts, accountId: e.accountId, kind: "step_up_result", passed: otpPasses(w.label(e.id)) };
  await w.store.insert(result, w.seq++);
  w.record.stepUps.push(result);
  if (result.passed) w.locks.verify(e);
  return result.passed;
}

const codeId = (eventId: string) => `${eventId}-otp`;
/** Whether an event's one-time code was passed, if it got one. */
const codeAnswer = (record: RunRecord, eventId: string) => record.stepUps.find((s) => s.id === codeId(eventId))?.passed;

/** A stopped event never went through: its device is locked out (R2), and history no longer counts it as done. */
async function stop(e: TripwireEvent, w: World, outcome: "blocked" | "failed"): Promise<Outcome> {
  w.locks.stop(e, outcome);
  await w.store.markRefused(e.id);
  return outcome;
}

/** Events the runner sent a one-time code for (`<event id>-otp`): each STEP-UP's, and each asked at the door after a stop. */
function codedIds(record: RunRecord): Set<string> {
  return new Set(record.stepUps.map((s) => s.id.replace(/-otp$/, "")));
}

/** Events that never went through: refused after a stop, blocked, or stopped at their step-up. */
function refusedIds(record: RunRecord): Set<string> {
  const stopped = record.decisions.filter((d) => d.outcome === "blocked" || d.outcome === "failed");
  return new Set([...record.denied.map((d) => d.eventId), ...stopped.map((d) => d.eventId)]);
}

/** Keeps the first error: later ones (a close after a failure, say) are consequences. A failed run carries no metrics. */
function fail(record: RunRecord, err: unknown) {
  delete record.metrics;
  if (record.status === "failed") return;
  record.status = "failed";
  record.error = err instanceof Error ? err.message : String(err);
}

/** Agents may only see the past, so the stream must be in time order. Equal times keep their input order. */
function assertInTimeOrder(events: TripwireEvent[]) {
  let previous = -Infinity;
  for (const e of events) {
    const t = Date.parse(e.ts);
    if (Number.isNaN(t)) throw new Error(`event ${e.id} has an invalid timestamp "${e.ts}"`);
    if (t < previous) throw new Error(`event ${e.id} at ${e.ts} is earlier than the event before it; the stream must be in time order`);
    previous = t;
  }
}

/** The runner answers step-ups from the labels (R3), so every event needs one. */
function labelLookup(labels: Label[], events: TripwireEvent[]): (id: string) => Label {
  const byId = new Map(labels.map((l) => [l.eventId, l]));
  const missing = events.find((e) => !byId.has(e.id));
  if (missing) throw new Error(`event ${missing.id} has no label`);
  return (id) => byId.get(id)!;
}

/** Every event's account must have a profile: a missing one means the input is broken, not that the account is new. */
function profileLookup(accounts: AccountProfile[], events: TripwireEvent[]): AgentContext["profile"] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const missing = events.find((e) => !byId.has(e.accountId));
  if (missing) throw new Error(`event ${missing.id} names ${missing.accountId}, which has no profile`);
  return (id) => byId.get(id);
}

/** Share of all known devices that use each browser string. */
export function browserShares(accounts: AccountProfile[]): AgentContext["uaShare"] {
  const devices = accounts.flatMap((a) => a.knownDevices);
  const counts = new Map<string, number>();
  for (const d of devices) counts.set(d.userAgent, (counts.get(d.userAgent) ?? 0) + 1);
  return (ua) => (counts.get(ua) ?? 0) / devices.length;
}
