import { type Finding, hasClient, isGuarded, patternRule } from "../agents/types.js";
import { type CaseFacts, factLines, patternText } from "../learning/analyst.js";
import { caseEvents, type IndicatorKey, type Known, measureCase, type Pattern, wouldHaveMatched } from "../learning/indicators.js";
import { type PatternRecall, RECALLS } from "../learning/recall.js";
import type { TokenUsage } from "../llm/client.js";
import type { Retrieval } from "../signals/meko.js";
import type { PastEvents } from "../store/store.js";
import type { AgentName, RiskSignal, TripwireEvent } from "../types.js";
import type { Analyst, AnalystResult } from "./analyst.js";
import type { LogLine } from "./journal.js";

/** A review (L3): Tripwire's own, from evidence, or a person's on the dashboard or with `npm run approve`. Approving adds the promoted memory. */
export type CaseReview = { at: string; by: string; reason?: string; memoryId?: string; approvalConversation?: string };
export type ReviewVerdict = { approve: boolean; at: string; by: string; reason?: string; standing?: Standing };
/** A person's word on the desk (P5): whose it is, when, and why. */
export type Word = { by: string; at: string; reason: string };
/** Where an approved pattern stands (L6): on probation its matches ask for a code, proven they block, and retired it matches nothing. */
export type Standing = "probation" | "proven" | "retired";

/** A closed case in a learning run's record (PRD L1–L4): what code measured, what the analyst drafted, its review, and its artifacts. */
export type Case = CaseFacts & {
  keys: IndicatorKey[];
  title: string;
  wouldHaveMatched: string[]; // events on other accounts, up to the close, that the pattern would have matched: what the approver sees (L3)
  draftedBy: string; // the model, or "template"
  fallback?: string; // why the template drafted when a model was asked
  modelCalls?: number;
  tokens?: TokenUsage;
  status: "draft" | "approved" | "rejected";
  waits?: string; // why a draft was left to a person
  review?: CaseReview;
  standing?: Standing; // an approved pattern's
  provenBy?: string; // the event it matched whose code failed
  retiredBy?: string; // the event it matched whose owner passed the code
  versions: { draft: string[]; report: string[] }; // the artifacts' content hashes, oldest first: each review adds a draft (L2)
};

/** Files one artifact under the account's case conversation and returns its content hash. */
export type FileArtifact = (accountId: string, filename: string, contentType: string, text: string) => Promise<string>;
/** Promotes a pattern (L4): its memory's ID, and the approval conversation the memory is linked to. Without Meko there's neither. */
export type Approval = { memoryId?: string; approvalConversation?: string };
export type Approve = (accountId: string, text: string) => Promise<Approval>;
/** A6: an agent searches the run's patterns datapack for approved patterns; the retrieval's returnedIds are their memory IDs. */
export type SearchPatterns = (agent: AgentName, e: TripwireEvent, query: string) => Promise<Retrieval>;
/** An agent's match of an approved pattern. */
export type Match = Finding & { agent: AgentName };

export type Cases = {
  /** The event went through or was refused, any code for it answered. A stop closes its account's case. */
  settled(e: TripwireEvent, stopped: boolean): Promise<void>;
  /** At `at`, the customer reported a payment that went through as money lost. */
  lost(e: TripwireEvent, at: string): Promise<void>;
  /** A stopped device came back to its account and answered its recovery code at `e` (R2): what that says about the stop. */
  recovered(stopId: string, e: TripwireEvent): Promise<void>;
  /** A person approves or rejects an account's draft (L3). False when none is waiting. */
  review(accountId: string, verdict: ReviewVerdict): Promise<boolean>;
  /** A person takes an account's approved pattern out of use (L6). False when none is in use. */
  retire(accountId: string, word: Word): Promise<boolean>;
  /** A6, before the agents' findings are shared: an agent's match of an approved pattern, by its browser, payee or sequence (learning/recall.ts). */
  recall(e: TripwireEvent): Promise<Match | undefined>;
  /** Whether a decision still weighs a signal: not once the pattern behind it is retired (L6). */
  counts(s: RiskSignal): boolean;
};
/** A run that doesn't learn closes no case, and recalls no pattern. */
export const noCases: Cases = { settled: async () => {}, lost: async () => {}, recovered: async () => {}, review: async () => false, retire: async () => false,
  recall: async () => undefined, counts: () => true };

const PATTERN_MATCH = { type: "pattern_match", score: 0.9 } as const;
const TRIPWIRE = "Tripwire";
const UNCONFIRMED = "it closed on a BLOCK, which gets no answer back, so nothing confirms it was an attack";
/** A stop on a failed login closes no case: the password check had already refused that login. */
const closesCase = (e: TripwireEvent) => (e.kind === "login" ? e.success : isGuarded(e));
/** Whether a case's pattern can still match. */
const inUse = (k: Case) => k.status === "approved" && k.standing !== "retired";
/** Whether a code's answer changes what a pattern may do: a failed one says nothing new about a proven pattern. */
const canChange = (k: Case, passed: boolean) => inUse(k) && (passed || k.standing !== "proven");

/** What the tracker needs from the engine, and the two maps the engine keeps for it. */
type TrackerDeps = {
  analyst: Analyst;
  file: FileArtifact;
  approve: Approve;
  search?: SearchPatterns; // without it, code checks every approved pattern itself
  code(eventId: string): boolean | undefined; // whether the one-time code for an event was passed, once it's answered
  verified(accountId: string, deviceId: string): boolean; // whether a device has passed a code on an account
  missed(e: TripwireEvent, events: TripwireEvent[], at: string): Promise<void>; // a reported loss, with its account's events in the hour up to it (L7)
  past: PastEvents;
  known: Known;
  cases: Map<string, Case>; // by account
  matches: Map<string, string>; // event → the account whose case's pattern it matched
  log(line: LogLine): Promise<void>;
  progress?: (line: string) => void;
};

/**
 * A learning run's cases (L1–L4, L6), one per account at most. A case closes at the account's first stop on a successful
 * login or a payment or credential change, or when a customer reports the money lost. Code measures the case, the analyst
 * drafts its pattern, and code counts the events the pattern would have matched. The draft and the incident report are
 * filed as artifacts, never as memories (R8). A failed code or a reported loss confirms the case, so Tripwire approves
 * its pattern at once, on probation; every other draft waits for a person, unless the blocked device comes back: its
 * recovery code confirms the case, or rejects it when the owner passes. An approved pattern that Meko recalls at a later
 * event counts only if this run approved it and hasn't retired it, and only on what's visible there (A6).
 */
export function caseTracker({ analyst, file, approve, search, code, verified, missed, past, known, cases, matches, log, progress }: TrackerDeps): Cases {
  /** The case whose pattern an event matched. */
  const matchedBy = (eventId: string) => cases.get(matches.get(eventId) ?? "");

  async function close(e: TripwireEvent, reason: Case["reason"], closedAt: string) {
    if (cases.has(e.accountId)) return;
    const indicators = measureCase(e, withIt(e, await past.nearby(e)), known);
    const facts: CaseFacts = { accountId: e.accountId, closedBy: e.id, closedAt, reason, indicators };
    const { draft, ...drafting } = await analyst(facts);
    const pattern: Pattern = { keys: draft.keys, indicators };
    const before = withIt(e, await past.upTo(e));
    const matched = wouldHaveMatched(pattern, e, before, known);
    const matches = new Set(matched);
    const { evidence, waits } = confirm(e, reason, pattern, before.filter((x) => matches.has(x.id)));
    const kase: Case = { ...facts, keys: draft.keys, title: draft.title, wouldHaveMatched: matched, ...draftedWith(drafting), status: "draft",
      ...(waits && { waits }), versions: { draft: [], report: [] } };
    await fileDraft(kase, file);
    kase.versions.report.push(await file(e.accountId, `case-${e.accountId}-report.md`, "text/markdown", reportText(kase, draft.report)));
    progress?.(`case ${e.accountId} closed at ${e.id} (${reason}): ${draft.keys.join(", ")}; it would have matched ${matched.length} event(s) on other accounts`);
    await approveOn(kase, evidence, closedAt);
    cases.set(kase.accountId, kase);
  }

  /** L3: a review and its line in the log, whether it's Tripwire's own or a person's. False when no draft is waiting. */
  async function reviewed(k: Case, v: ReviewVerdict): Promise<boolean> {
    if (!(await reviewCase(k, v, { approve, file }))) return false;
    cases.set(k.accountId, k);
    await log({ by: v.by, did: v.approve ? "approved" : "rejected", accountId: k.accountId, eventId: k.closedBy, reason: v.reason });
    return true;
  }

  /** L6: what an approved pattern may do from now on, with its line in the log. */
  async function stands(k: Case, now: Pick<Case, "standing" | "provenBy" | "retiredBy">, why: Pick<LogLine, "by" | "eventId" | "reason">) {
    Object.assign(k, now);
    await fileDraft(k, file);
    cases.set(k.accountId, k);
    await log({ ...why, did: now.standing === "proven" ? "proved" : "retired", accountId: k.accountId });
  }

  /** L3: on evidence, Tripwire approves a case's pattern itself, on probation. Without it, the draft waits for a person. */
  async function approveOn(k: Case, evidence: string | undefined, at: string) {
    if (!evidence) return progress?.(`case ${k.accountId} waits for a person: ${k.waits}`);
    await reviewed(k, { approve: true, at, by: TRIPWIRE, reason: `from evidence: ${evidence}`, standing: "probation" });
    progress?.(`case ${k.accountId} approved by ${TRIPWIRE} from evidence (${evidence}), on probation`);
  }

  /** L3: the outcome that confirms a case as it closes, or why its draft waits for a person. */
  function confirm(e: TripwireEvent, reason: Case["reason"], pattern: Pattern, matched: TripwireEvent[]): Confirmation {
    const failed = code(e.id) === false;
    if (reason === "stopped" && !failed) return { waits: UNCONFIRMED };
    return unlessTooBroad(pattern, matched, failed ? `code failed at ${e.id}` : `loss reported for ${e.id}`);
  }

  /** Evidence confirms a case, but not a pattern that would have matched an owner's event, nor a sequence other accounts already followed. */
  function unlessTooBroad(pattern: Pattern, matched: TripwireEvent[], evidence: string): Confirmation {
    const owners = matched.find(ownerPassed);
    if (owners) return { waits: `its pattern would have matched ${owners.id}, whose owner passed a code` };
    const everyday = pattern.keys.includes("sequence") && matched.length > 0;
    return everyday ? { waits: `its pattern counts on a sequence, and would have matched ${matched.length} event(s) on other accounts` } : { evidence };
  }

  /** Whether an event, or the device behind it, has passed a one-time code on its account: the owner's, then. */
  const ownerPassed = (e: TripwireEvent) => code(e.id) === true || (hasClient(e) && verified(e.accountId, e.deviceId));

  /**
   * L6: the code on a matched event answers for the pattern: its own, or a blocked one's recovery code. A failed one
   * proves the pattern, and one the owner passed retires it. Retired is final: a match from before can still get its answer.
   * shortcut: one passed code retires a pattern, right while no code lies (R3); with real customers, wait for a few.
   */
  async function answerFor(eventId: string, codeId = eventId) {
    const [k, passed] = [matchedBy(eventId), code(codeId)];
    if (!k || passed === undefined || !canChange(k, passed)) return;
    const reason = `the code at ${codeId} was ${passed ? "passed" : "failed"}`;
    await stands(k, passed ? { standing: "retired", retiredBy: eventId } : { standing: "proven", provenBy: eventId }, { by: TRIPWIRE, eventId, reason });
    progress?.(`the pattern of case ${k.accountId} is ${k.standing}: ${reason}`);
  }

  /** L3: the owner passed the recovery code, so the draft is rejected, or the pattern already approved from it is retired. */
  async function mistaken(k: Case, e: TripwireEvent) {
    const reason = `the owner passed a recovery code at ${e.id}, so the ${code(k.closedBy) === undefined ? "block" : "stop"} was a mistake`;
    if (inUse(k)) await stands(k, { standing: "retired", retiredBy: k.closedBy }, { by: TRIPWIRE, eventId: k.closedBy, reason });
    else await reviewed(k, { approve: false, at: e.ts, by: TRIPWIRE, reason });
    progress?.(`case ${k.accountId} ${k.standing ?? k.status} by ${TRIPWIRE}: ${reason}`);
  }

  /** L3: the recovery code failed, which confirms a case still waiting. */
  async function confirmed(k: Case, e: TripwireEvent) {
    if (k.status !== "draft") return;
    const { evidence, waits } = unlessTooBroad(k, await past.events(k.wouldHaveMatched), `recovery code failed at ${e.id}`);
    if (waits) {
      k.waits = waits;
      await fileDraft(k, file);
    }
    await approveOn(k, evidence, e.ts);
  }

  /** The pattern an event matches, a proven one first. */
  async function matchAmong(patterns: Case[], kind: PatternRecall, e: TripwireEvent): Promise<Case | undefined> {
    if (patterns.length === 0) return undefined;
    const near = await past.nearby(e);
    const matching = patterns.filter((c) => kind.matches(c, e, near, known));
    return matching.find((c) => c.standing === "proven") ?? matching[0];
  }

  /** One kind's search at an event, and the approved pattern it matches. */
  async function recallBy(kind: PatternRecall, e: TripwireEvent): Promise<Match | undefined> {
    const held = [...cases.values()].filter((c) => inUse(c) && c.keys.includes(kind.key));
    const query = held.length > 0 ? kind.query(e, held, known) : undefined;
    if (!query) return undefined;
    const agent = kind.agent(e);
    const r = await search?.(agent, e, query);
    const k = await matchAmong(r ? returnedBy(r, held) : held, kind, e);
    if (!k) return undefined;
    if (r) r.usedIds = [k.review!.memoryId!];
    matches.set(e.id, k.accountId);
    return { agent, ruleId: patternRule(agent, k.standing === "proven"), ...PATTERN_MATCH,
      evidence: `matches the pattern approved from case ${k.accountId}${r ? ` (memory ${k.review!.memoryId})` : ""}: ${k.title}` };
  }

  return {
    async settled(e, stopped) {
      await answerFor(e.id);
      if (stopped && closesCase(e)) await close(e, "stopped", e.ts);
    },
    async lost(e, at) {
      await missed(e, caseEvents(await past.nearby(e), e), at);
      await close(e, "money lost", at);
    },
    async recovered(stopId, e) {
      await answerFor(stopId, e.id);
      const k = cases.get(e.accountId);
      if (k?.closedBy !== stopId) return;
      await (code(e.id) ? mistaken(k, e) : confirmed(k, e));
      cases.set(k.accountId, k);
    },
    async review(accountId, verdict) {
      const k = cases.get(accountId);
      return k !== undefined && reviewed(k, verdict);
    },
    async retire(accountId, { by, reason }) {
      const k = cases.get(accountId);
      if (!k || !inUse(k)) return false;
      await stands(k, { standing: "retired" }, { by, eventId: k.closedBy, reason });
      return true;
    },
    async recall(e) {
      for (const kind of RECALLS) {
        const match = await recallBy(kind, e);
        if (match) return match;
      }
      return undefined;
    },
    counts: (s) => s.type !== PATTERN_MATCH.type || matchedBy(s.eventId)?.standing !== "retired",
  };
}

/** Of the patterns held, the ones a search returned, in its order. */
const returnedBy = (r: Retrieval, held: Case[]) => r.returnedIds.flatMap((id) => held.find((c) => c.review?.memoryId === id) ?? []);

/** A stop at the door refuses its event before it's stored, so the case that closes on it adds it. */
const withIt = (e: TripwireEvent, events: TripwireEvent[]) => (events.some((x) => x.id === e.id) ? events : [...events, e]);

/** What confirms a case, or why nothing does yet. */
type Confirmation = { evidence?: string; waits?: string };

/** Who drafted a case, and what it took, for the record. */
const draftedWith = ({ model, calls, tokens, fallback }: Omit<AnalystResult, "draft">) => ({ draftedBy: model ?? "template", ...(fallback && { fallback }),
  ...(calls > 0 && { modelCalls: calls }), ...(tokens && { tokens }) });

/**
 * L3, L4: a draft is reviewed once. Approving promotes its pattern. A person's word needs no probation, unless the
 * pattern would have matched events on other accounts: those may be customers', so it earns its BLOCK first (L6).
 * Rejecting only marks it. Either way a new version of the draft is filed (L2). A case already reviewed is left as it
 * is, and false comes back.
 */
export async function reviewCase(k: Case, v: ReviewVerdict, { approve, file }: { approve: Approve; file: FileArtifact }): Promise<boolean> {
  if (k.status !== "draft") return false;
  const approval = v.approve ? await approve(k.accountId, patternText(k)) : undefined;
  k.status = v.approve ? "approved" : "rejected";
  k.review = { at: v.at, by: v.by, ...(v.reason && { reason: v.reason }), ...approval };
  if (v.approve) k.standing = v.standing ?? (k.wouldHaveMatched.length > 0 ? "probation" : "proven");
  delete k.waits;
  await fileDraft(k, file);
  return true;
}

/** A new version of the case's draft (L2). A pattern's standing lives here and in the record, never in a memory (R8). */
async function fileDraft(k: Case, file: FileArtifact) {
  k.versions.draft.push(await file(k.accountId, `case-${k.accountId}-draft.json`, "application/json", draftJson(k)));
}

/** The draft as the approver gets it: its status, review and standing, the case, the pattern (the picked keys and every measured value), and its matches. */
function draftJson(k: Case): string {
  const { status, waits, review, standing, provenBy, retiredBy, accountId, closedBy, closedAt, reason, keys, indicators, title, wouldHaveMatched: matched,
    draftedBy } = k;
  return JSON.stringify({ status, waits, review, standing, provenBy, retiredBy, accountId, closedBy, closedAt, reason, title, pattern: { keys, indicators },
    wouldHaveMatched: matched, draftedBy }, null, 1); // a field the case doesn't have is left out
}

function reportText(k: Case, report: string): string {
  const matched = k.wouldHaveMatched.length ? `: ${k.wouldHaveMatched.join(", ")}` : "";
  return [`# ${k.title}`, "", `Case ${k.accountId}, closed at ${k.closedAt} by ${k.closedBy} (${k.reason}).`, "", report, "", "## Measured by code",
    ...factLines(k.indicators).map((l) => `- ${l}`), "",
    `The pattern (${k.keys.join(", ")}) would have matched ${k.wouldHaveMatched.length} event(s) on other accounts before the close${matched}.`,
    `Drafted by ${k.draftedBy === "template" ? "the template" : k.draftedBy}. No agent uses it unless it's approved (L3).`, ""].join("\n");
}
