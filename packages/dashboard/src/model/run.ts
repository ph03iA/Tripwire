import type { AccountProfile, Case, Decision, Denial, Label, RiskSignal, RunDetail, RunFinding, RunRecord, TripwireEvent } from "../engine";

/** A run, indexed for the pages: everything they look up by event or account. */
export type RunIndex = {
  record: RunRecord;
  events: TripwireEvent[]; // in time order, as replayed
  times: number[]; // each event's time in ms, for finding the playhead's place
  start: number;
  end: number;
  event: Map<string, TripwireEvent>;
  label: Map<string, Label>; // ground truth: what the agents never saw
  decision: Map<string, Decision>;
  denial: Map<string, Denial>; // refused at the door after a stop (R2)
  findings: Map<string, RunFinding[]>; // every agent finding on the event, shared or not
  signal: Map<string, RiskSignal>; // the shared ones (score ≥ 0.4), by "<eventId>/<ruleId>"
  account: Map<string, AccountProfile>;
  eventsOf: Map<string, TripwireEvent[]>;
  caseOf: Map<string, Case>;
  // The desk's only (live/desk.ts): a replay's searches name the pattern an event matched, and every code in it is answered.
  matched?: Map<string, string>; // event → the account whose case's pattern it matched
  waiting?: Set<string>; // the events whose one-time code nobody has answered yet
};

/** What the desk's pages are of, where a replay's have a run's ID: the service as it is now. */
export const LIVE = "live";
export const isLive = (run: RunIndex) => run.record.runId === LIVE;

export const signalKey = (s: { eventId: string; ruleId: string }) => `${s.eventId}/${s.ruleId}`;

export function indexRun({ record, stream }: RunDetail): RunIndex {
  const events = [...stream.events].sort((a, b) => a.ts.localeCompare(b.ts));
  const times = events.map((e) => Date.parse(e.ts));
  return {
    record,
    events,
    times,
    start: times[0] ?? 0,
    end: times.at(-1) ?? 0,
    event: new Map(events.map((e) => [e.id, e])),
    label: new Map(stream.labels.map((l) => [l.eventId, l])),
    decision: new Map(record.decisions.map((d) => [d.eventId, d])),
    denial: new Map(record.denied.map((d) => [d.eventId, d])),
    findings: groupBy(record.findings, (f) => f.eventId),
    signal: new Map(record.signals.map((s) => [signalKey(s), s])),
    account: new Map(stream.accounts.map((a) => [a.id, a])),
    eventsOf: groupBy(events, (e) => e.accountId),
    caseOf: new Map((record.cases ?? []).map((k) => [k.accountId, k])),
  };
}

export function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

/** Whether the event never went through: refused after a stop, blocked, or stopped at its step-up (as the metrics count it). */
export const isRefused = (run: RunIndex, eventId: string) => {
  const outcome = run.decision.get(eventId)?.outcome;
  return run.denial.has(eventId) || outcome === "blocked" || outcome === "failed" || outcome === "unanswered";
};

/** How many events happened at or before `t`. */
export const eventsUpTo = (run: RunIndex, t: number) => countUpTo(run.times, t);

/** How many of the sorted times are at or before `t`: a binary search. */
export function countUpTo(sorted: number[], t: number): number {
  let [lo, hi] = [0, sorted.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
