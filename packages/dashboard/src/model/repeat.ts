import type { Case, Decision, RiskSignal, TripwireEvent } from "../engine";
import { patternBehind } from "./anatomy";
import type { RunIndex } from "./run";

/** Customers' logins with the same rare browser as a case: how many, on how many accounts, and how many a pattern matched. */
export type Decoys = { accounts: number; logins: number; matched: number };
/** A learned pattern at work (A6): the case it came from, its approval, and the event it stopped. A customer who passed the code is no story. */
export type RepeatStory = {
  source: Case;
  stop?: Decision; // the decision that closed the case
  memoryId?: string;
  match: { signal: RiskSignal; event: TripwireEvent; decision?: Decision };
  decoys?: Decoys;
};

export function repeatStories(run: RunIndex): RepeatStory[] {
  return run.record.signals.filter((s) => s.type === "pattern_match").flatMap((signal) => {
    const link = patternBehind(run, signal.eventId);
    const event = run.event.get(signal.eventId);
    const decision = run.decision.get(signal.eventId);
    if (!link || !event || decision?.outcome === "passed") return [];
    const decoys = decoysOf(run, link.case);
    return [{ source: link.case, stop: run.decision.get(link.case.closedBy), memoryId: link.memoryId,
      match: { signal, event, decision }, ...(decoys ? { decoys } : {}) }];
  });
}

/** Customers' successful logins with a browser pattern's rare browser (ground truth): the pattern came back to them too, and must not match. */
export function decoysOf(run: RunIndex, k: Case): Decoys | undefined {
  const ua = k.keys.includes("browser") && k.indicators.browser?.userAgent;
  if (!ua) return undefined;
  const logins = run.events.filter((e) => e.kind === "login" && e.success && e.userAgent === ua && !run.label.get(e.id)?.attack);
  const matched = logins.filter((e) => (run.findings.get(e.id) ?? []).some((f) => f.type === "pattern_match")).length;
  return { accounts: new Set(logins.map((e) => e.accountId)).size, logins: logins.length, matched };
}
