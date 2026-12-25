import { type Action, boostsBehind, decide, policyRule, triggerOf, type Trigger, type Verdict, type Weighed } from "../agents/decision.js";
import { agentBatch, type AgentBatch, type Closer } from "../agents/batch.js";
import { guarded, keyOf } from "../agents/judgment.js";
import { AGENTS, agentsFor, detect, OWNER, toSignals } from "../agents/index.js";
import { aiSignals, type ReviewInput, reviewPrompt } from "../agents/review.js";
import { type Agent, type AgentContext, type Finding, hasClient } from "../agents/types.js";
import type { TokenUsage } from "../llm/client.js";
import { isRelevant, type SignalStore } from "../signals/local.js";
import type { Retrieval } from "../signals/meko.js";
import type { EventStore } from "../store/store.js";
import type { AgentName, RiskSignal, StepUpResultEvent, TripwireEvent } from "../types.js";
import { type Analyst, templateAnalyst } from "./analyst.js";
import { type Boost, type Boosts, noBoosts, ruleBoosts } from "./boosts.js";
import { type Approve, type Case, type Cases, caseTracker, noCases } from "./cases.js";
import type { Decider } from "./decider.js";
import { type Denial, type Locks, locks } from "./outcomes.js";
import type { Review, Reviewer } from "./review.js";
import type { Quote, Trace } from "./trace.js";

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

/** What the engine writes down as it works, and reads back. A replay keeps it in its run record. */
export type Journal = {
  findings: RunFinding[]; // every finding on a stored event, shared or not
  signals: RiskSignal[]; // the shared ones (score ≥ 0.4)
  decisions: Decision[]; // each once its outcome is known
  denied: Denial[]; // refused after a stop (R2): never scored or stored
  stepUps: StepUpResultEvent[]; // the answer to each one-time code (R3): every STEP-UP's, and each asked at the door after a stop (R2)
  reviews?: Review[]; // llm mode: every batch the agents' models reviewed, who answered, and what it added
  cases?: Case[]; // a learning run's closed cases: each one's draft, its review, and its artifacts' hashes (L1–L4)
  boosts?: Boost[]; // a learning run's rules boosted after a loss, and the passed code that undid each boost (L7)
};

/** llm mode: how the agents' models are asked. Without an analyst, a learning run drafts with the template. */
export type AiRun = { reviewer: Reviewer; decider?: Decider; analyst?: Analyst };

export type EngineParts = {
  store: EventStore;
  signals: SignalStore;
  trace: Trace;
  profile: AgentContext["profile"];
  uaShare: AgentContext["uaShare"];
  journal: Journal;
  learning?: { approve: Approve; progress?: (line: string) => void }; // learn from closed cases (R5)
  ai?: AiRun;
};

/** What the app does with an event now. On a STEP_UP it sends a one-time code to the account's registered phone, and `resolve` hears how that went. */
export type Answer = Action | "REFUSED";

/**
 * Tripwire, for whoever runs it: the replay plays the world around it (PRD R3), and a live service passes on what really
 * happens. It learns what the app would see for itself, a code's result and a reported loss, and never a label.
 */
export type Engine = {
  /** One event, in time order: the lock at the door (R2), the agents, then the decision (C1–C3). */
  handle(e: TripwireEvent): Promise<Answer>;
  /** The one-time code for an event was passed or failed: what the app does with the event now. */
  resolve(eventId: string, passed: boolean): Promise<Answer>;
  /** At `at`, the customer reported a payment that went through as money lost (L1, L7). */
  lost(eventId: string, at: string): Promise<void>;
  /** No more events are coming: every batch still waiting is reviewed, so every event an agent saw gets its model's review. */
  finish(): Promise<void>;
};

/** A decision until its outcome is known, with what that outcome will need. */
type Reviewed = { e: TripwireEvent; decision: Omit<Decision, "outcome">; used: RiskSignal[]; undoes: string[] };
/** An event waiting for its one-time code: asked for by a lock at the door, or by its own decision. */
type Waiting = { e: TripwireEvent; denial: Denial } | Reviewed;
type Batches = Map<string, AgentBatch>;
type Core = EngineParts & { ctx: AgentContext; locks: Locks; cases: Cases; boosts: Boosts; waiting: Map<string, Waiting>; seq: number; batches: Batches };

export function openEngine(parts: EngineParts): Engine {
  const { store, profile, uaShare } = parts;
  const core: Core = { ...parts, ...learningFrom(parts), ctx: { history: store, profile, uaShare }, locks: locks(profile), waiting: new Map(), seq: 0,
    batches: new Map(AGENTS.map((a) => [a.name, agentBatch()])) };
  return {
    handle: (e) => handle(e, core),
    resolve: (eventId, passed) => resolve(eventId, passed, core),
    lost: (eventId, at) => core.cases.lost(eventId, at),
    finish: () => flushBatches(core),
  };
}

/**
 * A learning run (R5) closes cases, and the analyst drafts each one's pattern into the run's patterns datapack (L1, L2).
 * An approved pattern is promoted there (L3, L4). A reported loss also boosts the rules that saw it coming (L7).
 */
function learningFrom({ learning, journal, trace, profile, uaShare, ai }: EngineParts): { cases: Cases; boosts: Boosts } {
  if (!learning) return { cases: noCases, boosts: noBoosts };
  const { approve, progress } = learning;
  const known = { share: uaShare, device: (acc: string, dev: string) => profile(acc)?.knownDevices.some((d) => d.id === dev) === true };
  const boosts = ruleBoosts(progress);
  const signalsOn = (events: TripwireEvent[]) => journal.signals.filter((s) => events.some((e) => e.id === s.eventId));
  const cases = caseTracker({ analyst: ai?.analyst ?? templateAnalyst, file: trace.artifact, approve, search: trace.patterns, known,
    code: (id) => codeAnswer(journal, id), missed: (e, events, at) => boosts.add(e.id, at, signalsOn(events)), progress });
  Object.assign(journal, { cases: cases.cases, boosts: boosts.boosts });
  return { cases, boosts };
}

/** What an earlier stop does to the event (R2): nothing, a refusal, or a one-time code before any agent sees it. */
async function handle(e: TripwireEvent, core: Core): Promise<Answer> {
  const denial = core.locks.deny(e) ?? core.locks.challenge(e);
  if (!denial) return letIn(e, core);
  if (denial.rule === "lock.device") return refuse(e, denial, core);
  core.waiting.set(e.id, { e, denial });
  return "STEP_UP";
}

/** A code's answer goes to whoever asked for it: the lock at the door, or the event's decision. */
async function resolve(eventId: string, passed: boolean, core: Core): Promise<Answer> {
  const waiting = core.waiting.get(eventId);
  if (!waiting) throw new Error(`no one-time code is waiting for an answer on ${eventId}`);
  core.waiting.delete(eventId);
  await answered(waiting.e, passed, core);
  return "denial" in waiting ? atTheDoor(waiting.e, waiting.denial, passed, core) : settle(waiting, passed ? "passed" : "failed", core);
}

/** A one-time code's answer, on record. A pass verifies the device on the account (R2). */
async function answered(e: TripwireEvent, passed: boolean, core: Core) {
  const result: StepUpResultEvent = { id: codeId(e.id), ts: e.ts, accountId: e.accountId, kind: "step_up_result", passed };
  await core.store.insert(result, core.seq++);
  core.journal.stepUps.push(result);
  if (passed) core.locks.verify(e);
}

const codeId = (eventId: string) => `${eventId}-otp`;
/** Whether an event's one-time code was passed, if it got one. */
const codeAnswer = (journal: Journal, eventId: string) => journal.stepUps.find((s) => s.id === codeId(eventId))?.passed;

/** The code a lock asked for: the owner passes, and the event goes on. An attacker fails, which is a stop, and the event is refused. */
async function atTheDoor(e: TripwireEvent, denial: Denial, passed: boolean, core: Core): Promise<Answer> {
  await core.trace.ledger(e.ts, ledgerLine(e, `STEP-UP by ${denial.rule} after ${denial.stopEventId}: code ${passed ? "passed" : "failed"}`));
  if (!passed) core.locks.stop(e, "failed");
  if (denial.rule === "lock.recovery") await answerBlock(denial.stopEventId, e, passed, core);
  return passed ? letIn(e, core) : refuse(e, denial, core);
}

/** A recovery code says whether an earlier BLOCK was right, to its decision and to the case it closed. */
async function answerBlock(blockedId: string, e: TripwireEvent, passed: boolean, core: Core) {
  core.journal.decisions.find((d) => d.eventId === blockedId)!.recovery = { eventId: e.id, passed };
  await core.cases.recovered(blockedId, e);
}

/** Refused at the door, so no agent sees the event and it isn't stored. */
async function refuse(e: TripwireEvent, denial: Denial, core: Core): Promise<Answer> {
  core.journal.denied.push(denial);
  await core.trace.ledger(e.ts, ledgerLine(e, `REFUSED by ${denial.rule} after ${denial.stopEventId}`));
  await core.cases.settled(e, denial.rule !== "lock.device"); // otherwise it failed its code at the door, which is a stop
  return "REFUSED";
}

/** The agents run first and the event is stored after, so no agent sees the present or the future. Then it's decided on. */
async function letIn(e: TripwireEvent, core: Core): Promise<Answer> {
  const staged = await detectAll(e, core.ctx, core.signals);
  await addPatternMatch(e, staged, core.cases);
  await core.store.insert(e, core.seq++); // if this fails, nothing from the event reaches the journal or the signal store
  core.cases.stored(e);
  await publish(staged, core);
  const added = core.ai ? await reviewBatches(e, staged, core, core.ai) : [];
  return review(e, [...staged.signals, ...added.filter((s) => s.eventId === e.id)], added, core);
}

type Staged = { findings: RunFinding[]; signals: RiskSignal[] };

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

async function publish(staged: Staged, { signals, journal }: Core) {
  for (const s of staged.signals) await signals.write(s);
  journal.findings.push(...staged.findings);
  journal.signals.push(...staged.signals);
}

/**
 * llm mode (M2.5): the event joins the batch of every agent that saw it, and a batch that can't wait is reviewed now,
 * before the event's decision. Returns the signals the models added, which that decision sees at once.
 */
async function reviewBatches(e: TripwireEvent, staged: Staged, core: Core, ai: AiRun): Promise<RiskSignal[]> {
  const context = await decisionContext(e, staged.signals, core);
  const added: RiskSignal[] = [];
  for (const agent of agentsFor(e)) {
    const batch = core.batches.get(agent.name)!;
    batch.add(e, staged.findings.filter((f) => f.agent === agent.name));
    const reason = batch.closer(e, context.withEvidence);
    if (reason) added.push(...(await reviewBatch(agent, reason, e.id, reason === "decision" ? context.recalled : [], core, ai)));
  }
  return added;
}

/** Whether the event will get a decision with evidence, and the earlier signals it sees: the search its decision reuses. */
async function decisionContext(e: TripwireEvent, onEvent: RiskSignal[], core: Core): Promise<{ withEvidence: boolean; recalled: RiskSignal[] }> {
  const owner = OWNER[e.kind];
  const visible = owner ? onEvent.filter((s) => core.signals.sees(owner, s)) : [];
  if (!owner || !triggerOf(e, visible)) return { withEvidence: false, recalled: [] };
  const recalled = (await core.signals.forDecision(owner, e)).filter(core.cases.counts);
  return { withEvidence: visible.length + recalled.length > 0, recalled };
}

/** One model review of an agent's waiting batch. What it adds goes out like any signal; the rules' signals are untouched. */
async function reviewBatch(agent: Agent, reason: Closer, closedBy: string, recalled: RiskSignal[], core: Core, ai: AiRun): Promise<RiskSignal[]> {
  const input: ReviewInput = { agent, ...core.batches.get(agent.name)!.take(core.uaShare), recalled };
  const prompt = reviewPrompt(input);
  const { proposed, ...answer } = await ai.reviewer(input);
  const added = aiSignals(agent.name, proposed, input.events, core.journal.signals);
  for (const s of added) await core.signals.write(s);
  core.journal.signals.push(...added);
  core.journal.reviews!.push({ agent: agent.name, reason, closedBy, events: input.events.length, promptChars: prompt.system.length + prompt.user.length,
    ...answer, proposed: proposed.length, added: added.length });
  return added;
}

async function flushBatches(core: Core) {
  if (!core.ai) return;
  for (const agent of AGENTS) if (core.batches.get(agent.name)!.size() > 0) await reviewBatch(agent, "end", "end of stream", [], core, core.ai);
}

/**
 * The decision agent on a stored event (PRD C1–C3). It sees what its mode allows: in OFF mode only the signals of the
 * agent that owns the event, from earlier events and from this one. An event with nothing to review goes into the
 * day's allow ledger (C5).
 */
async function review(e: TripwireEvent, onEvent: RiskSignal[], batchAdded: RiskSignal[], core: Core): Promise<Answer> {
  const owner = OWNER[e.kind];
  const visible = owner ? onEvent.filter((s) => core.signals.sees(owner, s)) : [];
  const trigger = owner && triggerOf(e, visible);
  if (!owner || !trigger) {
    await core.trace.ledger(e.ts, ledgerLine(e, "ALLOW unreviewed", onEvent, core.trace.retrievalsFor(e.id)));
    await core.cases.settled(e, false);
    return "ALLOW";
  }
  const reviewed = await decideOn(e, owner, trigger, visible, batchAdded, core);
  const outcome = outcomeNow(reviewed.decision, core.journal);
  if (outcome) return settle(reviewed, outcome, core);
  core.waiting.set(e.id, reviewed);
  await core.store.setRefused(e.id, true); // until its code is passed it hasn't happened, so it can't vouch for a device or a payee
  return "STEP_UP";
}

/** The verdict and its record, timed with the searches behind it. */
async function decideOn(e: TripwireEvent, owner: AgentName, trigger: Trigger, visible: RiskSignal[], batchAdded: RiskSignal[], core: Core): Promise<Reviewed> {
  const t0 = performance.now();
  const { verdict, how, weighed } = await judge(e, owner, await decisionSignals(e, owner, visible, batchAdded, core), core);
  const { quotes, missing } = verdict.action === "ALLOW" ? { quotes: [], missing: [] } : await core.trace.quotes(e, verdict);
  const latencyMs = Math.round(performance.now() - t0);
  const decision = { eventId: e.id, accountId: e.accountId, ts: e.ts, trigger, action: verdict.action, risk: verdict.risk,
    capped: verdict.capped, signalsUsed: verdict.used.map(keyOf), ...boostedIn(verdict), rulesApplied: rulesOf(verdict),
    reasoning: verdict.reasoning, quotes, ...(missing.length ? { missingQuotes: missing } : {}), retrievals: core.trace.retrievalsFor(e.id),
    conversationId: core.trace.caseOf(e.accountId), latencyMs, ...how };
  return { e, decision, used: verdict.used, undoes: boostsBehind(verdict, e, weighed, core.profile(e.accountId)) };
}

/** A decision's outcome, unless it has to wait for a code. One code per event: the one it passed at the door answers its STEP-UP too. */
function outcomeNow({ eventId, action }: Reviewed["decision"], journal: Journal): Outcome | undefined {
  if (action === "ALLOW") return "allowed";
  if (action === "BLOCK") return "blocked";
  return codeAnswer(journal, eventId) ? "passed" : undefined;
}

/** What the app does with a decided event. */
const AFTER: Record<Outcome, Answer> = { allowed: "ALLOW", passed: "ALLOW", failed: "REFUSED", blocked: "BLOCK" };

/** A decision's outcome is known: what it changes, then the decision's record and trace, then the account's case. */
async function settle({ e, decision, used, undoes }: Reviewed, outcome: Outcome, core: Core): Promise<Answer> {
  const stopped = outcome === "blocked" || outcome === "failed";
  if (stopped) core.locks.stop(e, outcome);
  if (outcome !== "allowed") await core.store.setRefused(e.id, stopped); // a stopped event never went through
  if (outcome === "passed") core.boosts.undo(undoes, e.id);
  const settled: Decision = { ...decision, outcome };
  core.journal.decisions.push(settled);
  await writeDown(e, settled, used, core.trace);
  await core.cases.settled(e, stopped);
  return AFTER[outcome];
}

/** A STEP-UP or BLOCK gets its own trace turn (C4), and an ALLOW a line in the day's ledger (C5). */
async function writeDown(e: TripwireEvent, d: Decision, used: RiskSignal[], trace: Trace) {
  const { action, outcome, reasoning } = d;
  if (action === "ALLOW") return trace.ledger(e.ts, ledgerLine(e, `ALLOW reviewed (${d.trigger}), risk ${d.risk.toFixed(2)}`, used, d.retrievals));
  await trace.flagged({ eventId: e.id, action, outcome, reasoning, record: d, ...weighedBy(d) }, e.accountId);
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
async function judge(e: TripwireEvent, owner: AgentName, signals: Weighed[], core: Core): Promise<Judged> {
  const [profile, passedAt] = [core.profile(e.accountId), core.locks.passedAt(e)];
  const rules: Judged = { verdict: decide(e, signals, profile, passedAt), how: {}, weighed: signals };
  if (!core.ai?.decider) return rules;
  const base: How = { rules: { action: rules.verdict.action, risk: rules.verdict.risk } };
  if (signals.length === 0) return { ...rules, how: { ...base, decidedBy: "rules", guardrails: ["no evidence: allowed without a model call"] } };
  const deviceFirstUsed = hasClient(e) ? await core.ctx.history.deviceFirstUsed(e.accountId, e.deviceId) : null;
  const r = await core.ai.decider({ event: e, signals, profile, deviceFirstUsed }, async (entity) => weigh(await core.signals.lookup(owner, e, entity), core));
  const asked: How = { ...base, modelCalls: r.calls, ...(r.tokens && { tokens: r.tokens }), ...(r.needMore && { needMore: r.needMore }) };
  if (!r.judgment) return { ...rules, how: { ...asked, decidedBy: "rules", guardrails: [r.fallback ?? "no judgment"] } };
  const verdict = guarded(r.judgment, e, r.signals, profile, passedAt);
  return { verdict, how: { ...asked, decidedBy: r.model, ...guardrailOn(r.judgment.action, verdict) }, weighed: r.signals };
}

/** What learning does to the signals a decision weighs: a retired pattern's matches no longer count (L6), and a loss boosts its rules (L7). */
const weigh = (signals: RiskSignal[], core: Core): Weighed[] => signals.filter(core.cases.counts).map(core.boosts.weigh);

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
async function decisionSignals(e: TripwireEvent, owner: AgentName, visible: RiskSignal[], batchAdded: RiskSignal[], core: Core): Promise<Weighed[]> {
  const fresh = batchAdded.filter((s) => s.eventId !== e.id && isRelevant(s, e) && core.signals.sees(owner, s));
  const all = weigh([...(await core.signals.forDecision(owner, e)), ...visible, ...fresh], core);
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
