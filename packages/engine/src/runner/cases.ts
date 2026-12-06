import { RARE_UA_SHARE } from "../agents/device.js";
import type { Finding } from "../agents/types.js";
import { type CaseFacts, factLines, patternText } from "../learning/analyst.js";
import { type IndicatorKey, type Known, matchesLogin, measureCase, wouldHaveMatched } from "../learning/indicators.js";
import type { TokenUsage } from "../llm/client.js";
import type { Retrieval } from "../signals/meko.js";
import type { Label, TripwireEvent } from "../types.js";
import type { Analyst } from "./analyst.js";
import { isGuarded } from "./outcomes.js";

/** A review (L3): the simulated analyst's in a batch run, or a person's with `npm run approve`. Approving adds the promoted memory. */
export type CaseReview = { at: string; by: string; reason?: string; memoryId?: string; approvalConversation?: string };
export type ReviewVerdict = { approve: boolean; at: string; by: string; reason?: string };

/** A closed case in a learning run's record (PRD L1–L4): what code measured, what the analyst drafted, its review, and its artifacts. */
export type Case = CaseFacts & {
  keys: IndicatorKey[];
  title: string;
  wouldHaveMatched: string[]; // logins on other accounts, up to the close, that the pattern would have matched: what the approver sees (L3)
  draftedBy: string; // the model, or "template"
  fallback?: string; // why the template drafted when a model was asked
  modelCalls?: number;
  tokens?: TokenUsage;
  status: "draft" | "approved" | "rejected";
  review?: CaseReview;
  versions: { draft: string[]; report: string[] }; // the artifacts' content hashes, oldest first: each review adds a draft (L2)
};

/** Files one artifact under the account's case conversation and returns its content hash. */
export type FileArtifact = (accountId: string, filename: string, contentType: string, text: string) => Promise<string>;
/** Promotes a pattern (L4): its memory's ID, and the approval conversation the memory is linked to. */
export type Approval = { memoryId: string; approvalConversation: string };
export type Approve = (accountId: string, text: string) => Promise<Approval>;
/** A6: searches the run's patterns datapack for approved patterns; the retrieval's returnedIds are their memory IDs. */
export type SearchPatterns = (e: TripwireEvent, query: string) => Promise<Retrieval>;

export type Cases = {
  /** After each event: a stop closes its account's case, and a payment that went through is reported a simulated day later. */
  settled(e: TripwireEvent, how: { stored: boolean; stopped: boolean }): Promise<void>;
  /** Before each event: the losses the world reports and the reviews due by then. With no time, at the end of the stream: the losses only. */
  due(ts?: string): Promise<void>;
  /** A6, before the agents' findings are shared: the device agent's match of an approved pattern at a successful login on a rare browser string. */
  recall(e: TripwireEvent): Promise<Finding | undefined>;
};
/** A run that doesn't learn closes no case, and recalls no pattern. */
export const noCases: Cases = { settled: async () => {}, due: async () => {}, recall: async () => undefined };

const DAY_MS = 24 * 60 * 60_000;
const PATTERN_MATCH = { ruleId: "device.pattern-match", type: "pattern_match", score: 0.9 } as const; // code measured it, so it can BLOCK
const SIMULATED = "simulated analyst";
/** A stop on a failed login closes no case: the password check had already refused that login. */
const closesCase = (e: TripwireEvent) => (e.kind === "login" ? e.success : isGuarded(e));

/**
 * A learning run's cases (L1–L4), one per account at most. A case closes at the account's first stop on a successful
 * login or a payment or credential change, or when money leaves it: the world reports a payment that went through a
 * simulated day later, as a chargeback would, from the labels the agents never see. Code measures the case, the analyst
 * drafts its pattern, and code counts the logins the pattern would have matched. The draft and the incident report are
 * filed as artifacts, never as memories (R8). A simulated day after the close, the world stands in for an analyst who
 * checked the case; a review that would fall after the stream ends is left to a person (`npm run approve`). An approved
 * pattern that Meko recalls at a later login counts only if this run approved it, and only on what's visible there (A6).
 */
export function caseTracker({ analyst, file, approve, search, label, known, progress }: {
  analyst: Analyst; file: FileArtifact; approve: Approve; search: SearchPatterns; label: (id: string) => Label; known: Known; progress?: (line: string) => void;
}): Cases & { cases: Case[] } {
  const seen: TripwireEvent[] = []; // every stored event, in order
  const lost: { e: TripwireEvent; reportedAt: number }[] = []; // payments that went through, in time order, until the world reports them
  const reviews: { k: Case; at: number }[] = []; // in time order, since cases close in time order
  const closed = new Set<string>();
  const cases: Case[] = [];

  async function close(e: TripwireEvent, reason: Case["reason"], closedAt: string) {
    if (closed.has(e.accountId)) return;
    closed.add(e.accountId);
    const events = seen.includes(e) ? seen : [...seen, e]; // a stop at the door refused its event before it was stored
    const indicators = measureCase(e, events, known);
    const facts: CaseFacts = { accountId: e.accountId, closedBy: e.id, closedAt, reason, indicators };
    const { draft, model, calls, tokens, fallback } = await analyst(facts);
    const matched = wouldHaveMatched({ keys: draft.keys, indicators }, e, events, known);
    const kase: Case = { ...facts, keys: draft.keys, title: draft.title, wouldHaveMatched: matched, draftedBy: model ?? "template",
      ...(fallback && { fallback }), ...(calls > 0 && { modelCalls: calls }), ...(tokens && { tokens }), status: "draft", versions: { draft: [], report: [] } };
    cases.push(kase);
    kase.versions.draft.push(await file(e.accountId, draftFile(e.accountId), "application/json", draftJson(kase)));
    kase.versions.report.push(await file(e.accountId, `case-${e.accountId}-report.md`, "text/markdown", reportText(kase, draft.report)));
    reviews.push({ k: kase, at: Date.parse(closedAt) + DAY_MS });
    progress?.(`case ${e.accountId} closed at ${e.id} (${reason}): ${draft.keys.join(", ")}; it would have matched ${matched.length} other login(s)`);
  }

  async function simulatedReview({ k, at }: { k: Case; at: number }) {
    const verdict = simulatedVerdict(k, label);
    await reviewCase(k, { ...verdict, at: new Date(at).toISOString(), by: SIMULATED }, { approve, file });
    progress?.(`case ${k.accountId} ${k.status} by the ${SIMULATED}: ${verdict.reason}`);
  }

  return {
    cases,
    async settled(e, { stored, stopped }) {
      if (stored) seen.push(e);
      if (stopped && closesCase(e)) return close(e, "stopped", e.ts);
      if (stored && !stopped && label(e.id).takeoverStep) lost.push({ e, reportedAt: Date.parse(e.ts) + DAY_MS });
    },
    async due(ts) {
      const now = ts === undefined ? Infinity : Date.parse(ts);
      while (lost.length > 0 && lost[0]!.reportedAt <= now) {
        const { e, reportedAt } = lost.shift()!;
        await close(e, "money lost", new Date(reportedAt).toISOString());
      }
      if (ts === undefined) return; // no simulated time passes after the stream ends, so its drafts wait for a person
      while (reviews.length > 0 && reviews[0]!.at <= now) await simulatedReview(reviews.shift()!);
    },
    async recall(e) {
      if (e.kind !== "login" || !e.success || known.share(e.userAgent) >= RARE_UA_SHARE) return undefined; // where device.rare-ua fires
      const r = await search(e, `approved attack pattern: browser "${e.userAgent}", with failed logins on many accounts`);
      const k = r.returnedIds.map((id) => cases.find((c) => c.review?.memoryId === id)).find((c) => c !== undefined && matchesLogin(c, e, seen, known));
      if (!k) return undefined;
      r.usedIds = [k.review!.memoryId!];
      return { ...PATTERN_MATCH, evidence: `matches the pattern approved from case ${k.accountId} (memory ${k.review!.memoryId}): ${k.title}` };
    },
  };
}

/** L3 in batch runs: approve a confirmed attack's pattern unless it would have matched a legit login, and reject every other draft. */
export function simulatedVerdict(k: Case, label: (id: string) => Label): { approve: boolean; reason: string } {
  if (!label(k.closedBy).attack) return { approve: false, reason: "not a confirmed attack" };
  const legit = k.wouldHaveMatched.filter((id) => !label(id).attack);
  if (legit.length) return { approve: false, reason: `it would have matched ${legit.length} legit login(s): ${legit.join(", ")}` };
  return { approve: true, reason: "a confirmed attack, and it would have matched no legit login" };
}

/**
 * L3, L4: a draft is reviewed once. Approving promotes its pattern; rejecting only marks it. Either way a new version of
 * the draft is filed (L2). A case already reviewed is left as it is, and false comes back.
 */
export async function reviewCase(k: Case, v: ReviewVerdict, { approve, file }: { approve: Approve; file: FileArtifact }): Promise<boolean> {
  if (k.status !== "draft") return false;
  const approval = v.approve ? await approve(k.accountId, patternText(k)) : undefined;
  k.status = v.approve ? "approved" : "rejected";
  k.review = { at: v.at, by: v.by, ...(v.reason && { reason: v.reason }), ...approval };
  k.versions.draft.push(await file(k.accountId, draftFile(k.accountId), "application/json", draftJson(k)));
  return true;
}

const draftFile = (accountId: string) => `case-${accountId}-draft.json`;

/** The draft as the approver gets it: its status and review, the case, the pattern (the picked keys and every measured value), and its matches. */
function draftJson(k: Case): string {
  const { status, review, accountId, closedBy, closedAt, reason, keys, indicators, title, wouldHaveMatched: matched, draftedBy } = k;
  return JSON.stringify({ status, ...(review && { review }), accountId, closedBy, closedAt, reason, title, pattern: { keys, indicators },
    wouldHaveMatched: matched, draftedBy }, null, 1);
}

function reportText(k: Case, report: string): string {
  const matched = k.wouldHaveMatched.length ? `: ${k.wouldHaveMatched.join(", ")}` : "";
  return [`# ${k.title}`, "", `Case ${k.accountId}, closed at ${k.closedAt} by ${k.closedBy} (${k.reason}).`, "", report, "", "## Measured by code",
    ...factLines(k.indicators).map((l) => `- ${l}`), "",
    `The pattern (${k.keys.join(", ")}) would have matched ${k.wouldHaveMatched.length} login(s) on other accounts before the close${matched}.`,
    `Drafted by ${k.draftedBy === "template" ? "the template" : k.draftedBy}. No agent uses it unless it's approved (L3).`, ""].join("\n");
}
