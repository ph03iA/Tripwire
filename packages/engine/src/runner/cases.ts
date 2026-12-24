import { type Finding, hasClient, isGuarded, patternRule } from "../agents/types.js";
import { type CaseFacts, factLines, patternText } from "../learning/analyst.js";
import { caseEvents, type IndicatorKey, type Known, measureCase, type Pattern, wouldHaveMatched } from "../learning/indicators.js";
import { type PatternRecall, RECALLS } from "../learning/recall.js";
import type { TokenUsage } from "../llm/client.js";
import type { Retrieval } from "../signals/meko.js";
import type { AgentName, RiskSignal, TripwireEvent } from "../types.js";
import type { Analyst, AnalystResult } from "./analyst.js";

/** A review (L3): Tripwire's own, from evidence, or a person's on the dashboard or with `npm run approve`. Approving adds the promoted memory. */
export type CaseReview = { at: string; by: string; reason?: string; memoryId?: string; approvalConversation?: string };
export type ReviewVerdict = { approve: boolean; at: string; by: string; reason?: string; standing?: Standing };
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
/** Promotes a pattern (L4): its memory's ID, and the approval conversation the memory is linked to. */
export type Approval = { memoryId: string; approvalConversation: string };
export type Approve = (accountId: string, text: string) => Promise<Approval>;
/** A6: an agent searches the run's patterns datapack for approved patterns; the retrieval's returnedIds are their memory IDs. */
export type SearchPatterns = (agent: AgentName, e: TripwireEvent, query: string) => Promise<Retrieval>;
/** An agent's match of an approved pattern. */
export type Match = Finding & { agent: AgentName };

export type Cases = {
  /** After each event: a stop closes its account's case, and a payment that went through is reported a simulated day later. */
  settled(e: TripwireEvent, how: { stored: boolean; stopped: boolean }): Promise<void>;
  /** Before each event: the losses the world reports by then. With no time, at the end of the stream: the rest of them. */
  due(ts?: string): Promise<void>;
  /** A blocked device came back to its account and answered its recovery code at `e` (R2): what that says about the BLOCK. */
  recovered(blockedId: string, e: TripwireEvent): Promise<void>;
  /** A6, before the agents' findings are shared: an agent's match of an approved pattern, by its browser, payee or sequence (learning/recall.ts). */
  recall(e: TripwireEvent): Promise<Match | undefined>;
  /** Whether a decision still weighs a signal: not once the pattern behind it is retired (L6). */
  counts(s: RiskSignal): boolean;
};
/** A run that doesn't learn closes no case, and recalls no pattern. */
export const noCases: Cases = { settled: async () => {}, due: async () => {}, recovered: async () => {}, recall: async () => undefined, counts: () => true };

const DAY_MS = 24 * 60 * 60_000;
const PATTERN_MATCH = { type: "pattern_match", score: 0.9 } as const;
const TRIPWIRE = "Tripwire";
const UNCONFIRMED = "it closed on a BLOCK, which gets no answer back, so nothing confirms it was an attack";
/** A stop on a failed login closes no case: the password check had already refused that login. */
const closesCase = (e: TripwireEvent) => (e.kind === "login" ? e.success : isGuarded(e));

/**
 * What the tracker needs from the run. Learning never sees a label (R3): `code` and `reportsLoss` are the outcomes the
 * app would see for itself.
 */
type TrackerDeps = {
  analyst: Analyst;
  file: FileArtifact;
  approve: Approve;
  search: SearchPatterns;
  code(eventId: string): boolean | undefined; // whether the one-time code for an event was passed, once it's answered
  reportsLoss(e: TripwireEvent): boolean; // whether the world will report a payment that went through as money lost
  missed(e: TripwireEvent, events: TripwireEvent[], at: string): void; // a reported loss, with its account's events in the hour up to it (L7)
  known: Known;
  progress?: (line: string) => void;
};

/**
 * A learning run's cases (L1–L4, L6), one per account at most. A case closes at the account's first stop on a successful
 * login or a payment or credential change, or when money leaves it: the world reports a payment that went through a
 * simulated day later, as a chargeback would. Code measures the case, the analyst drafts its pattern, and code counts
 * the events the pattern would have matched. The draft and the incident report are filed as artifacts, never as memories
 * (R8). A failed code or a reported loss confirms the case, so Tripwire approves its pattern at once, on probation;
 * every other draft waits for a person, unless the blocked device comes back: its recovery code confirms the case, or
 * rejects it when the owner passes. An approved pattern that Meko recalls at a later event counts only if this run
 * approved it and hasn't retired it, and only on what's visible there (A6).
 */
export function caseTracker({ analyst, file, approve, search, code, reportsLoss, missed, known, progress }: TrackerDeps): Cases & { cases: Case[] } {
  const seen: TripwireEvent[] = []; // every stored event, in order
  const lost: { e: TripwireEvent; reportedAt: number }[] = []; // payments that went through, in time order, until the world reports them
  const closed = new Set<string>();
  const cases: Case[] = [];
  const matches = new Map<string, Case>(); // event → the case whose pattern it matched

  async function close(e: TripwireEvent, reason: Case["reason"], closedAt: string) {
    if (closed.has(e.accountId)) return;
    closed.add(e.accountId);
    const events = seen.includes(e) ? seen : [...seen, e]; // a stop at the door refused its event before it was stored
    const indicators = measureCase(e, events, known);
    const facts: CaseFacts = { accountId: e.accountId, closedBy: e.id, closedAt, reason, indicators };
    const { draft, ...drafting } = await analyst(facts);
    const pattern: Pattern = { keys: draft.keys, indicators };
    const matched = wouldHaveMatched(pattern, e, events, known);
    const { evidence, waits } = confirm(e, reason, pattern, matched);
    const kase: Case = { ...facts, keys: draft.keys, title: draft.title, wouldHaveMatched: matched, ...draftedWith(drafting), status: "draft",
      ...(waits && { waits }), versions: { draft: [], report: [] } };
    cases.push(kase);
    await fileDraft(kase, file);
    kase.versions.report.push(await file(e.accountId, `case-${e.accountId}-report.md`, "text/markdown", reportText(kase, draft.report)));
    progress?.(`case ${e.accountId} closed at ${e.id} (${reason}): ${draft.keys.join(", ")}; it would have matched ${matched.length} event(s) on other accounts`);
    await approveOn(kase, evidence, closedAt);
  }

  /** L3: on evidence, Tripwire approves a case's pattern itself, on probation. Without it, the draft waits for a person. */
  async function approveOn(k: Case, evidence: string | undefined, at: string) {
    if (!evidence) return progress?.(`case ${k.accountId} waits for a person: ${k.waits}`);
    await reviewCase(k, { approve: true, at, by: TRIPWIRE, reason: `from evidence: ${evidence}`, standing: "probation" }, { approve, file });
    progress?.(`case ${k.accountId} approved by ${TRIPWIRE} from evidence (${evidence}), on probation`);
  }

  /** L3: the outcome that confirms a case as it closes, or why its draft waits for a person. */
  function confirm(e: TripwireEvent, reason: Case["reason"], pattern: Pattern, matched: string[]): Confirmation {
    const failed = code(e.id) === false;
    if (reason === "stopped" && !failed) return { waits: UNCONFIRMED };
    return unlessTooBroad(pattern, matched, failed ? `code failed at ${e.id}` : `loss reported for ${e.id}`);
  }

  /** Evidence confirms a case, but not a pattern that would have matched an owner's event, nor a sequence other accounts already followed. */
  function unlessTooBroad(pattern: Pattern, matched: string[], evidence: string): Confirmation {
    const owners = matched.find(ownerPassed);
    if (owners) return { waits: `its pattern would have matched ${owners}, whose owner passed a code` };
    const everyday = pattern.keys.includes("sequence") && matched.length > 0;
    return everyday ? { waits: `its pattern counts on a sequence, and would have matched ${matched.length} event(s) on other accounts` } : { evidence };
  }

  /** Whether the device behind an event has passed a one-time code on its account: the owner's, then. */
  function ownerPassed(eventId: string): boolean {
    if (code(eventId) === true) return true;
    const own = seen.find((e) => e.id === eventId)!;
    return seen.some((e) => e.accountId === own.accountId && hasClient(e) && hasClient(own) && e.deviceId === own.deviceId && code(e.id) === true);
  }

  /**
   * L6: the code on a matched event answers for the pattern: its own, or a blocked one's recovery code. A failed one
   * proves the pattern, and one the owner passed retires it.
   * shortcut: one passed code retires a pattern, right while no code lies (R3); with real customers, wait for a few.
   */
  async function answerFor(eventId: string, codeId = eventId) {
    const [k, passed] = [matches.get(eventId), code(codeId)];
    if (!k || passed === undefined || (!passed && k.standing === "proven")) return;
    Object.assign(k, passed ? { standing: "retired", retiredBy: eventId } : { standing: "proven", provenBy: eventId });
    await fileDraft(k, file);
    progress?.(`the pattern of case ${k.accountId} is ${k.standing}: the code at ${codeId} was ${passed ? "passed" : "failed"}`);
  }

  /** One kind's search at an event, and the approved pattern it matches, a proven one first. */
  async function recallBy(kind: PatternRecall, e: TripwireEvent): Promise<Match | undefined> {
    const held = cases.filter((c) => c.status === "approved" && c.standing !== "retired" && c.keys.includes(kind.key));
    const query = held.length > 0 ? kind.query(e, held, known) : undefined;
    if (!query) return undefined;
    const agent = kind.agent(e);
    const r = await search(agent, e, query);
    const matching = r.returnedIds.flatMap((id) => held.find((c) => c.review?.memoryId === id) ?? []).filter((c) => kind.matches(c, e, seen, known));
    const k = matching.find((c) => c.standing === "proven") ?? matching[0];
    if (!k) return undefined;
    r.usedIds = [k.review!.memoryId!];
    matches.set(e.id, k);
    return { agent, ruleId: patternRule(agent, k.standing === "proven"), ...PATTERN_MATCH,
      evidence: `matches the pattern approved from case ${k.accountId} (memory ${k.review!.memoryId}): ${k.title}` };
  }

  return {
    cases,
    async settled(e, { stored, stopped }) {
      if (stored) seen.push(e);
      await answerFor(e.id);
      if (stopped && closesCase(e)) return close(e, "stopped", e.ts);
      if (stored && !stopped && reportsLoss(e)) lost.push({ e, reportedAt: Date.parse(e.ts) + DAY_MS });
    },
    async due(ts) {
      const now = ts === undefined ? Infinity : Date.parse(ts);
      while (lost.length > 0 && lost[0]!.reportedAt <= now) {
        const { e, reportedAt } = lost.shift()!;
        const at = new Date(reportedAt).toISOString();
        missed(e, caseEvents(seen, e), at);
        await close(e, "money lost", at);
      }
    },
    async recovered(blockedId, e) {
      await answerFor(blockedId, e.id);
      const k = cases.find((c) => c.closedBy === blockedId && c.status === "draft");
      if (!k) return;
      if (code(e.id)) {
        const reason = `the owner passed a recovery code at ${e.id}, so the block was a mistake`;
        await reviewCase(k, { approve: false, at: e.ts, by: TRIPWIRE, reason }, { approve, file });
        return progress?.(`case ${k.accountId} rejected by ${TRIPWIRE}: ${reason}`);
      }
      const { evidence, waits } = unlessTooBroad(k, k.wouldHaveMatched, `recovery code failed at ${e.id}`);
      if (waits) {
        k.waits = waits;
        await fileDraft(k, file);
      }
      await approveOn(k, evidence, e.ts);
    },
    async recall(e) {
      for (const kind of RECALLS) {
        const match = await recallBy(kind, e);
        if (match) return match;
      }
      return undefined;
    },
    counts: (s) => s.type !== PATTERN_MATCH.type || matches.get(s.eventId)?.standing !== "retired",
  };
}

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
