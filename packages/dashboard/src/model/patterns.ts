import type { Case, Decision, Retrieval, RunRecord, TripwireEvent } from "../engine";
import { sentence } from "./format";
import { decoysOf, type Decoys } from "./repeat";
import type { RunIndex } from "./run";

/** A login an approved pattern matched (A6), and what was decided on it. */
export type PatternUse = { event: TripwireEvent; decision?: Decision };
/** An approved pattern at work in the run (U4): how often the device agent's search returned it, and the logins it matched. */
export type LearnedPattern = { case: Case; memoryId: string; returned: number; matches: PatternUse[]; decoys?: Decoys };
/** A learning run's cases as a person reviews them (L3): the drafts waiting, the library, and the rejected drafts. */
export type PatternBook = { drafts: Case[]; approved: LearnedPattern[]; rejected: Case[]; searches: number };

const DEVICE = "tripwire:device"; // the only agent that searches the patterns, at a login from a rare browser (A6)
const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

// The case's indicators as the approver reads them (learning/analyst.ts factLines), shortened to chips.
export const INDICATOR: Record<Case["keys"][number], (k: Case) => string> = {
  browser: (k) => `rare browser · ${pct(k.indicators.browser?.share ?? 0)} of devices`,
  spray: (k) => `spray · ${k.indicators.spray?.failedLogins} failed logins on ${k.indicators.spray?.accounts} accounts`,
  newDevice: () => "new device",
  payees: (k) => `${k.indicators.payees.length} payee${k.indicators.payees.length === 1 ? "" : "s"}`,
  sequence: (k) => k.indicators.sequence.join(" → "),
};

export const approver = (k: Case) => sentence(k.review?.by ?? "a person");
/** The outcome Tripwire approved a pattern on (L3), to follow "approved". A person's approval has none: their reason is their own. */
export const onEvidence = (k: Case) => (k.review?.by === "Tripwire" && k.review.reason ? `, ${k.review.reason}` : "");

/** Where an approved pattern stands (L6), and the login that settled it. None in a record from before patterns had a standing. */
export function standingOf(k: Case): { word: string; note: string; eventId?: string } | undefined {
  if (!k.standing) return undefined;
  const says = {
    probation: { word: "On probation", note: "a match asks for a code, and can't block until one fails it" },
    proven: { word: "Proven", note: k.provenBy ? "a login it matched failed the code, so its matches block" : "a person approved it, so its matches block" },
    retired: { word: "Retired", note: "the owner of a login it matched passed the code, so it matches nothing now" },
  }[k.standing];
  const eventId = k.retiredBy ?? k.provenBy;
  return { ...says, ...(eventId ? { eventId } : {}) };
}

/** The cases in the order they closed. None for a run that doesn't learn. */
export function patternBook(run: RunIndex): PatternBook | undefined {
  const cases = run.record.cases;
  if (!run.record.learning || !cases) return undefined;
  const searches = (run.record.retrievals ?? []).filter((r) => r.agent === DEVICE);
  const by = (status: Case["status"]) => cases.filter((k) => k.status === status);
  return {
    drafts: by("draft"),
    approved: by("approved").flatMap((k) => (k.review?.memoryId ? [learned(run, k, k.review.memoryId, searches)] : [])),
    rejected: by("rejected"),
    searches: searches.length,
  };
}

function learned(run: RunIndex, k: Case, memoryId: string, searches: Retrieval[]): LearnedPattern {
  const matches = searches.filter((r) => r.usedIds.includes(memoryId)).flatMap((r) => {
    const event = run.event.get(r.eventId);
    return event ? [{ event, decision: run.decision.get(r.eventId) }] : [];
  });
  const decoys = k.keys.includes("browser") ? decoysOf(run, k) : undefined; // only a browser pattern can come back to a customer's browser
  return { case: k, memoryId, returned: searches.filter((r) => r.returnedIds.includes(memoryId)).length, matches, ...(decoys ? { decoys } : {}) };
}

/** A review promotes or files the pattern in Meko, so only a live learning run's drafts can be reviewed: the server's own rule. */
export const reviewable = (record: Pick<RunRecord, "meko" | "learning">) => record.meko === "on" && Boolean(record.learning);
