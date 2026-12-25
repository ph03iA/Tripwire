import { isDeepStrictEqual } from "node:util";
import { type Action, boostsBehind, decide, policyRule, type Trigger, triggerOf, type Verdict, type Weighed } from "../agents/decision.js";
import { agentBatch, type AgentBatch, type Closer } from "../agents/batch.js";
import { guarded, keyOf } from "../agents/judgment.js";
import { AGENTS, agentsFor, detect, OWNER, toSignals } from "../agents/index.js";
import { aiSignals, type ReviewInput, reviewPrompt } from "../agents/review.js";
import { type Agent, type AgentContext, hasClient } from "../agents/types.js";
import { isRelevant, type SignalStore } from "../signals/local.js";
import type { Retrieval } from "../signals/meko.js";
import { type Db, SavedMap, transaction } from "../store/db.js";
import type { EventStore } from "../store/store.js";
import type { AgentName, RiskSignal, StepUpResultEvent, TripwireEvent } from "../types.js";
import { type Analyst, templateAnalyst } from "./analyst.js";
import { type Boost, type Boosts, noBoosts, ruleBoosts } from "./boosts.js";
import { type Approve, type Case, type Cases, caseTracker, type FileArtifact, noCases, type SearchPatterns, type Word } from "./cases.js";
import type { Decider } from "./decider.js";
import { type Decision, type Journal, type JournalStore, openJournal, type Outcome, type RunFinding } from "./journal.js";
import { inMode, type Mode } from "./modes.js";
import { type Denial, type Lock, type Locks, locks } from "./outcomes.js";
import type { Review, Reviewer } from "./review.js";
import type { Trace } from "./trace.js";

/** llm mode: how the agents' models are asked. Without an analyst, a learning run drafts with the template. */
export type AiRun = { reviewer: Reviewer; decider?: Decider; analyst?: Analyst };

export type EngineParts = {
  mode: Mode;
  store: EventStore;
  signals: SignalStore;
  trace: Trace;
  profile: AgentContext["profile"];
  uaShare: AgentContext["uaShare"];
  learning?: { file: FileArtifact; approve: Approve; search?: SearchPatterns; progress?: (line: string) => void }; // learn from closed cases (R5)
  ai?: AiRun; // its batches and reviews live in memory only, so a run that has to survive a restart can't use it
};

/** A call that can't be right, whoever made it. Nothing has changed, and making it again won't help. */
export class CallerError extends Error {}

/** What the app does with an event now. On a STEP_UP it sends a one-time code to the account's registered phone, and `resolve` hears how that went. */
export type Answer = Action | "REFUSED";
/**
 * The answer to an event, what Tripwire decided on it (a softer mode than `enforce` can answer with less), and why: the
 * rules behind that, then the lock or policy that decided. An event with nothing to review has none.
 */
export type Reply = { answer: Answer; action: Action; risk?: number; rules: string[]; reasoning?: string };
/**
 * What a person can do (P5): approve or reject the draft of an account's case (L3), take its approved pattern out of use
 * (L6), or reopen the lock on a device that failed its code, so it gets one more when it comes back (R2).
 */
export type Act = Word & ({ do: "approve" | "reject" | "retire"; accountId: string } | { do: "reopen"; deviceId: string });

/**
 * Tripwire, for whoever runs it: the replay plays the world around it (PRD R3), and a live service passes on what really
 * happens. It learns what the app would see for itself, a code's result and a reported loss, and never a label.
 *
 * One call at a time. Each is one transaction, so an event is handled in full or not at all, and everything it changed is
 * in the store's database: an engine opened on it later carries on from there (P2). A call that fails leaves the engine
 * out of step with its database, so open a new one.
 */
export type Engine = {
  /** One event, in time order: the lock at the door (R2), the agents, then the decision (C1–C3). */
  handle(e: TripwireEvent): Promise<Answer>;
  /** The one-time code for an event was passed or failed: what the app does with the event now. The same answer again changes nothing. */
  resolve(eventId: string, passed: boolean): Promise<Answer>;
  /** At `at`, the customer reported a payment that went through as money lost (L1, L7). It counts once, however often it's reported. */
  lost(eventId: string, at: string): Promise<void>;
  /** A person's word on a case or a lock, with its line in the log (P5). An error when there's nothing left to do it to. */
  act(a: Act): Promise<void>;
  /** No more events are coming: every batch still waiting is reviewed, so every event an agent saw gets its model's review. */
  finish(): Promise<void>;
  /** What the app does now with an event the engine has already handled, and why; nothing for one it hasn't. An ID that's on record for another event is an error. */
  answerTo(e: TripwireEvent): Promise<Reply | undefined>;
  /**
   * One-time codes asked for at least this many minutes ago can't be answered any more, and their events stay refused.
   * Silence says nothing about who holds the phone, so it stops nobody.
   */
  expire(minutes: number): Promise<void>;
  /** Everything written down so far. */
  journal(): Promise<Journal>;
};

/** A decision until its outcome is known, with what that outcome will need. */
type Reviewed = { e: TripwireEvent; decision: Omit<Decision, "outcome">; used: RiskSignal[]; undoes: string[] };
/** An event waiting for its one-time code: asked for by a lock at the door, or by its own decision. */
type Waiting = { e: TripwireEvent; denial: Denial } | Reviewed;
type Core = EngineParts & { ctx: AgentContext; journal: JournalStore; state: State; locks: Locks; cases: Cases; boosts: Boosts;
  batches: Map<string, AgentBatch>; reviews: Review[] };

/**
 * What the engine keeps in memory as well as in its database, since it needs it at every event or in the middle of one.
 * shortcut: every code and verified device ever is loaded at each start; past about a million of them, query those two instead.
 */
type State = Awaited<ReturnType<typeof loadState>>;
const loadState = async (db: Db) => ({
  lockedDevices: await SavedMap.load<Lock>(db, "locked_devices"), // by device
  lockedAccounts: await SavedMap.load<string>(db, "locked_accounts"), // account → its first stop
  verifiedDevices: await SavedMap.load<string>(db, "verified_devices"), // account and device → when it last passed a code there
  waiting: await SavedMap.load<Waiting>(db, "waiting_codes"), // by event
  codes: await SavedMap.load<boolean>(db, "codes"), // event → whether its one-time code was passed
  losses: await SavedMap.load<string>(db, "losses"), // event → when its payment was reported lost
  cases: await SavedMap.load<Case>(db, "cases"), // by account
  matches: await SavedMap.load<string>(db, "pattern_matches"), // event → the account whose case's pattern it matched
  boosts: await SavedMap.load<Boost>(db, "boosts"), // by loss and rule
});

export async function openEngine(parts: EngineParts): Promise<Engine> {
  const { store, profile, uaShare } = parts;
  const [state, journal] = [await loadState(store.db), openJournal(store.db)];
  const lock = locks(profile, { devices: state.lockedDevices, accounts: state.lockedAccounts, passed: state.verifiedDevices });
  const core: Core = { ...parts, ...learningFrom(parts, state, journal, lock), ctx: { history: store, profile, uaShare }, journal, state, locks: lock,
    batches: new Map(AGENTS.map((a) => [a.name, agentBatch()])), reviews: [] };
  const call = <T>(run: () => Promise<T>) => transaction(store.db, async () => {
    const result = await run();
    for (const map of Object.values(state)) await map.save(store.db);
    return result;
  });
  return {
    handle: (e) => call(() => handle(e, core)),
    resolve: (eventId, passed) => call(() => resolve(eventId, passed, core)),
    lost: (eventId, at) => call(() => lost(eventId, at, core)),
    act: (a) => call(() => act(a, core)),
    finish: () => call(() => flushBatches(core)),
    answerTo: (e) => answerTo(e, core),
    expire: (minutes) => call(() => expire(minutes, core)),
    journal: async () => ({ ...(await journal.read()), ...(parts.ai && { reviews: core.reviews }),
      ...(parts.learning && { cases: [...state.cases.values()], boosts: [...state.boosts.values()] }) }),
  };
}

/**
 * A learning run (R5) closes cases, and the analyst drafts each one's pattern into the run's patterns datapack (L1, L2).
 * An approved pattern is promoted there (L3, L4). A reported loss also boosts the rules that saw it coming (L7), but not
 * in shadow mode, where no code would ever undo a boost.
 */
function learningFrom({ learning, mode, store, profile, uaShare, ai }: EngineParts, state: State, journal: JournalStore, { verified }: Locks): { cases: Cases; boosts: Boosts } {
  if (!learning) return { cases: noCases, boosts: noBoosts };
  const known = { share: uaShare, device: (acc: string, dev: string) => profile(acc)?.knownDevices.some((d) => d.id === dev) === true };
  const boosts = mode === "shadow" ? noBoosts : ruleBoosts(state.boosts, learning.progress);
  const cases = caseTracker({ ...learning, analyst: ai?.analyst ?? templateAnalyst, known, past: store, verified, cases: state.cases, matches: state.matches,
    code: (id) => state.codes.get(id), missed: async (e, events, at) => boosts.add(e.id, at, await journal.signalsOn(events)), log: journal.log });
  return { cases, boosts };
}

/** What an earlier stop does to the event (R2): nothing, a refusal, or a one-time code before any agent sees it. */
async function handle(e: TripwireEvent, core: Core): Promise<Answer> {
  const denial = core.locks.deny(e) ?? core.locks.challenge(e);
  if (!denial) return letIn(e, core);
  const answer = inMode(LOCKS[denial.rule].action, e, core.mode);
  if (answer === "ALLOW") return letIn(e, core);
  if (answer === "BLOCK") return refuse(e, denial, false, core);
  core.state.waiting.set(e.id, { e, denial });
  return "STEP_UP";
}

/** A code's answer goes to whoever asked for it: the lock at the door, or the event's decision. */
async function resolve(eventId: string, passed: boolean, core: Core): Promise<Answer> {
  const waiting = core.state.waiting.get(eventId);
  if (!waiting) return answeredBefore(eventId, passed, core);
  core.state.waiting.delete(eventId);
  await answered(waiting.e, passed, core);
  return "denial" in waiting ? atTheDoor(waiting.e, waiting.denial, passed, core) : settle(waiting, passed ? "passed" : "failed", core);
}

/** The same answer to a code again gets what's on record. Any other answer nobody waits for is an error. */
async function answeredBefore(eventId: string, passed: boolean, core: Core): Promise<Answer> {
  if (core.state.codes.get(eventId) !== passed) throw new CallerError(`no one-time code is waiting for an answer on ${eventId}`);
  return (await onRecord(eventId, core))!.reply.answer;
}

/** A one-time code's answer, on record. A pass verifies the device on the account (R2). */
async function answered(e: TripwireEvent, passed: boolean, core: Core) {
  const result: StepUpResultEvent = { id: `${e.id}-otp`, ts: e.ts, accountId: e.accountId, kind: "step_up_result", passed };
  await core.store.insert(result);
  core.state.codes.set(e.id, passed);
  if (passed) core.locks.verify(e);
}

async function lost(eventId: string, at: string, core: Core) {
  if (core.state.losses.has(eventId)) return;
  const found = await onRecord(eventId, core);
  if (!found || !wentThrough(found)) throw new CallerError(`a loss was reported for ${eventId}, which isn't a payment that went through`);
  await core.cases.lost(found.e, at);
  core.state.losses.set(eventId, at);
}

async function act(a: Act, core: Core): Promise<void> {
  const word: Word = { by: a.by, at: a.at, reason: a.reason };
  if (a.do === "reopen") return reopen(a.deviceId, word, core);
  const done = a.do === "retire" ? await core.cases.retire(a.accountId, word) : await core.cases.review(a.accountId, { ...word, approve: a.do === "approve" });
  if (!done) throw new CallerError(`${a.accountId} has no ${a.do === "retire" ? "pattern in use" : "draft waiting for a review"}`);
}

/** A person can't unlock a device, only let it try again: whoever talks them into it still needs the account's phone. */
async function reopen(deviceId: string, { by, reason }: Word, core: Core) {
  const lock = core.locks.reopen(deviceId);
  if (!lock) throw new CallerError(`${deviceId} has no failed code to try again: it isn't stopped, or it gets a code anyway when it comes back`);
  await core.journal.log({ by, did: "reopened", accountId: lock.accountId, eventId: lock.stopEventId, deviceId, reason });
}

/** Whether money left on it: a payment the bank approved and Tripwire didn't stop. */
const wentThrough = ({ e, reply }: OnRecord) => e.kind === "transaction" && e.status === "approved" && reply.answer === "ALLOW";

async function answerTo(e: TripwireEvent, core: Core): Promise<Reply | undefined> {
  const found = await onRecord(e.id, core);
  if (found && !isDeepStrictEqual({ ...found.e, ts: e.ts }, e)) throw new CallerError(`${e.id} is already on record for another event`);
  return found?.reply; // only its time may differ: an app that sends it again may stamp it again
}

type OnRecord = { e: TripwireEvent; reply: Reply };
/** An event as it's on record, wherever it got to: waiting for its code, refused at the door, or stored. */
async function onRecord(eventId: string, { state, journal, store }: Core): Promise<OnRecord | undefined> {
  const waiting = state.waiting.get(eventId);
  if (waiting) return { e: waiting.e, reply: { answer: "STEP_UP", ...("denial" in waiting ? lockedBy(waiting.denial) : decidedBy(waiting.decision)) } };
  const refused = await journal.denial(eventId);
  if (refused) return { e: refused.e, reply: { answer: "REFUSED", ...lockedBy(refused.denial) } };
  const [e] = await store.events([eventId]);
  return e && { e, reply: afterwards(await journal.decision(eventId)) };
}

/** A stored event's reply: its decision's outcome, or an ALLOW when nothing about it needed one. */
const afterwards = (d: Decision | undefined): Reply => (d ? { answer: AFTER[d.outcome], ...decidedBy(d) } : { answer: "ALLOW", action: "ALLOW", rules: [] });
const decidedBy = ({ action, risk, rulesApplied, reasoning }: Reviewed["decision"]) => ({ action, risk, rules: rulesApplied, reasoning });
const lockedBy = ({ rule, stopEventId }: Denial) => ({ action: LOCKS[rule].action, rules: [rule], reasoning: `${LOCKS[rule].why} ${stopEventId}` });
/** What each lock at the door calls for, and why. */
const LOCKS: Record<Denial["rule"], { action: Action; why: string }> = {
  "lock.device": { action: "BLOCK", why: "this device was stopped at" },
  "lock.recovery": { action: "STEP_UP", why: "this device was stopped on this account, and gets one code to clear it: the stop was at" },
  "lock.unverified-device": { action: "STEP_UP", why: "this account had a stop, and this device hasn't passed a code on it since: the stop was at" },
};

async function expire(minutes: number, core: Core) {
  const late = await core.store.db.query<{ id: string }>("select id from waiting_codes where asked_at <= now() - $1 * interval '1 minute' order by n", [minutes]);
  for (const { id } of late) {
    const waiting = core.state.waiting.get(id)!;
    core.state.waiting.delete(id);
    if ("denial" in waiting) await turnedAway(waiting.e, waiting.denial, core);
    else await decided(waiting, "unanswered", core);
  }
}

/** The code a lock asked for: the owner passes, and the event goes on. An attacker fails, which is a stop, and the event is refused. */
async function atTheDoor(e: TripwireEvent, denial: Denial, passed: boolean, core: Core): Promise<Answer> {
  await core.trace.ledger(e.ts, ledgerLine(e, `STEP-UP by ${denial.rule} after ${denial.stopEventId}: code ${passed ? "passed" : "failed"}`));
  if (!passed) core.locks.stop(e, "failed");
  if (denial.rule === "lock.recovery") await answerStop(denial.stopEventId, e, passed, core);
  return passed ? letIn(e, core) : refuse(e, denial, true, core);
}

/** A recovery code says whether the stop before it was right, to its decision and to the case it closed. */
async function answerStop(stopId: string, e: TripwireEvent, passed: boolean, core: Core) {
  await core.journal.recovered(stopId, { eventId: e.id, passed });
  await core.cases.recovered(stopId, e);
}

/** Refused at the door, so no agent sees the event and it isn't stored with the others. */
async function turnedAway(e: TripwireEvent, denial: Denial, core: Core) {
  await core.journal.denied(denial, e);
  await core.trace.ledger(e.ts, ledgerLine(e, `REFUSED by ${denial.rule} after ${denial.stopEventId}`));
}

/** `stopped`: it failed its code at the door, which is a stop of its own. */
async function refuse(e: TripwireEvent, denial: Denial, stopped: boolean, core: Core): Promise<Answer> {
  await turnedAway(e, denial, core);
  await core.cases.settled(e, stopped);
  return "REFUSED";
}

/** The agents run first and the event is stored after, so no agent sees the present or the future. Then it's decided on. */
async function letIn(e: TripwireEvent, core: Core): Promise<Answer> {
  const staged = await detectAll(e, core.ctx, core.signals);
  await addPatternMatch(e, staged, core.cases);
  await core.store.insert(e, staged.findings);
  await share(staged.signals, core);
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

/** Shared first, then written down: Meko gives each signal an ID, and the record keeps it. */
async function share(added: RiskSignal[], { signals, journal }: Core) {
  for (const s of added) await signals.write(s);
  await journal.signals(added);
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
  const added = aiSignals(agent.name, proposed, input.events, await core.journal.signalsOn(input.events));
  await share(added, core);
  core.reviews.push({ agent: agent.name, reason, closedBy, events: input.events.length, promptChars: prompt.system.length + prompt.user.length,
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
  const outcome = outcomeNow(reviewed, core);
  if (outcome) return settle(reviewed, outcome, core);
  core.state.waiting.set(e.id, reviewed);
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
function outcomeNow({ e, decision }: Reviewed, { mode, state }: Core): Outcome | undefined {
  const answer = inMode(decision.action, e, mode);
  if (answer === "ALLOW") return decision.action === "ALLOW" ? "allowed" : "watched";
  if (answer === "BLOCK") return "blocked";
  return state.codes.get(e.id) ? "passed" : undefined;
}

/** What the app does with a decided event. */
const AFTER: Record<Outcome, Answer> = { allowed: "ALLOW", watched: "ALLOW", passed: "ALLOW", failed: "REFUSED", blocked: "BLOCK", unanswered: "REFUSED" };

/** A decision's outcome is known: what it changes, then the decision's record and trace, then the account's case. */
async function settle(reviewed: Reviewed, outcome: Outcome, core: Core): Promise<Answer> {
  const { e, undoes } = reviewed;
  const stopped = outcome === "blocked" || outcome === "failed";
  if (stopped) core.locks.stop(e, outcome);
  if (outcome !== "allowed") await core.store.setRefused(e.id, stopped); // a stopped event never went through
  if (outcome === "passed") core.boosts.undo(undoes, e.id);
  await decided(reviewed, outcome, core);
  await core.cases.settled(e, stopped);
  return AFTER[outcome];
}

/** A decision goes on record once its outcome is known. */
async function decided({ e, decision, used }: Reviewed, outcome: Outcome, core: Core) {
  const settled: Decision = { ...decision, outcome };
  await core.journal.decided(settled);
  await writeDown(e, settled, used, core.trace);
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
