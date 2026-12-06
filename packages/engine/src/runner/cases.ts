import { type CaseFacts, factLines } from "../learning/analyst.js";
import { type IndicatorKey, type Known, measureCase, wouldHaveMatched } from "../learning/indicators.js";
import type { TokenUsage } from "../llm/client.js";
import type { Label, TripwireEvent } from "../types.js";
import type { Analyst } from "./analyst.js";
import { isGuarded } from "./outcomes.js";

/** A closed case in a learning run's record (PRD L1, L2): what code measured, what the analyst drafted, and its artifacts. */
export type Case = CaseFacts & {
  keys: IndicatorKey[];
  title: string;
  wouldHaveMatched: string[]; // logins on other accounts, up to the close, that the pattern would have matched: what the approver sees (L3)
  draftedBy: string; // the model, or "template"
  fallback?: string; // why the template drafted when a model was asked
  modelCalls?: number;
  tokens?: TokenUsage;
  versions: { draft: string[]; report: string[] }; // the artifacts' content hashes, oldest first: each review adds one (L2)
};

/** Files one artifact under the account's case conversation and returns its content hash. */
export type FileArtifact = (accountId: string, filename: string, contentType: string, text: string) => Promise<string>;

export type Cases = {
  /** After each event: a stop closes its account's case, and a payment that went through is reported a simulated day later. */
  settled(e: TripwireEvent, how: { stored: boolean; stopped: boolean }): Promise<void>;
  /** Before each event, and with no time at the end of the stream: closes the cases whose loss the world has reported by then. */
  due(ts?: string): Promise<void>;
};
/** A run that doesn't learn closes no case. */
export const noCases: Cases = { settled: async () => {}, due: async () => {} };

const DAY_MS = 24 * 60 * 60_000;
/** A stop on a failed login closes no case: the password check had already refused that login. */
const closesCase = (e: TripwireEvent) => (e.kind === "login" ? e.success : isGuarded(e));

/**
 * A learning run's cases (L1, L2), one per account at most. A case closes at the account's first stop on a successful
 * login or a payment or credential change, or when money leaves it: the world reports a payment that went through a
 * simulated day later, as a chargeback would, from the labels the agents never see. Code measures the case, the analyst
 * drafts its pattern, and code counts the logins the pattern would have matched. The draft and the incident report are
 * filed as artifacts, never as memories (R8).
 */
export function caseTracker({ analyst, file, label, known, progress }: {
  analyst: Analyst; file: FileArtifact; label: (id: string) => Label; known: Known; progress?: (line: string) => void;
}): Cases & { cases: Case[] } {
  const seen: TripwireEvent[] = []; // every stored event, in order
  const lost: { e: TripwireEvent; reportedAt: number }[] = []; // payments that went through, in time order, until the world reports them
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
      ...(fallback && { fallback }), ...(calls > 0 && { modelCalls: calls }), ...(tokens && { tokens }), versions: { draft: [], report: [] } };
    cases.push(kase);
    kase.versions.draft.push(await file(e.accountId, `case-${e.accountId}-draft.json`, "application/json", draftJson(kase)));
    kase.versions.report.push(await file(e.accountId, `case-${e.accountId}-report.md`, "text/markdown", reportText(kase, draft.report)));
    progress?.(`case ${e.accountId} closed at ${e.id} (${reason}): ${draft.keys.join(", ")}; it would have matched ${matched.length} other login(s)`);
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
    },
  };
}

/** The draft as the approver gets it: the case, the pattern (the picked keys and every measured value), and its matches. */
function draftJson(k: Case): string {
  const { accountId, closedBy, closedAt, reason, keys, indicators, title, wouldHaveMatched: matched, draftedBy } = k;
  return JSON.stringify({ status: "draft", accountId, closedBy, closedAt, reason, title, pattern: { keys, indicators }, wouldHaveMatched: matched,
    draftedBy }, null, 1);
}

function reportText(k: Case, report: string): string {
  const matched = k.wouldHaveMatched.length ? `: ${k.wouldHaveMatched.join(", ")}` : "";
  return [`# ${k.title}`, "", `Case ${k.accountId}, closed at ${k.closedAt} by ${k.closedBy} (${k.reason}).`, "", report, "", "## Measured by code",
    ...factLines(k.indicators).map((l) => `- ${l}`), "",
    `The pattern (${k.keys.join(", ")}) would have matched ${k.wouldHaveMatched.length} login(s) on other accounts before the close${matched}.`,
    `Drafted by ${k.draftedBy === "template" ? "the template" : k.draftedBy}. No agent uses it unless a person approves it (L3).`, ""].join("\n");
}
