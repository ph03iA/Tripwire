import type { Action, AgentName, Decision, Denial, Label, RunFinding, TripwireEvent } from "../engine";
import { ACTION_LABEL, fmtRisk, fmtTime, kindLabel } from "./format";
import { eventsUpTo, type RunIndex } from "./run";

export type ActionFilter = "all" | "flagged" | Action;
export type FeedFilter = { action: ActionFilter; agent?: AgentName };
/** One event as the run saw it, with its ground truth beside it for the views that show it. */
export type FeedRow = { event: TripwireEvent; decision?: Decision; denial?: Denial; findings: RunFinding[]; label?: Label };
/** A mark on the playback strip: a decision, or an event refused at the door after a stop. */
export type Tick = { t: number; eventId: string; action: Action | "REFUSED"; risk: number };

export const rowOf = (run: RunIndex, e: TripwireEvent): FeedRow => ({
  event: e,
  decision: run.decision.get(e.id),
  denial: run.denial.get(e.id),
  findings: run.findings.get(e.id) ?? [],
  label: run.label.get(e.id),
});

const ACTION_TEST: Record<ActionFilter, (r: FeedRow) => boolean> = {
  all: () => true,
  flagged: (r) => r.denial !== undefined || (r.decision !== undefined && r.decision.action !== "ALLOW"),
  ALLOW: (r) => r.decision?.action === "ALLOW",
  STEP_UP: (r) => r.decision?.action === "STEP_UP",
  BLOCK: (r) => r.decision?.action === "BLOCK",
};

export const matches = (r: FeedRow, f: FeedFilter) => ACTION_TEST[f.action](r) && (!f.agent || r.findings.some((x) => x.agent === f.agent));

/** The feed at time t: the newest matching events first, at most `limit` of them, and how many match so far. */
export function feedRows(run: RunIndex, t: number, filter: FeedFilter, limit = 50): { rows: FeedRow[]; total: number } {
  const rows: FeedRow[] = [];
  let total = 0;
  for (let i = eventsUpTo(run, t) - 1; i >= 0; i--) {
    const row = rowOf(run, run.events[i]!);
    if (!matches(row, filter)) continue;
    total++;
    if (rows.length < limit) rows.push(row);
  }
  return { rows, total };
}

export function ticks(run: RunIndex): Tick[] {
  const decided = run.record.decisions.map((d) => ({ t: Date.parse(d.ts), eventId: d.eventId, action: d.action, risk: d.risk }));
  const refused = run.record.denied.map((d) => ({ t: Date.parse(run.event.get(d.eventId)?.ts ?? ""), eventId: d.eventId, action: "REFUSED" as const, risk: 1 }));
  return [...decided, ...refused].sort((a, b) => a.t - b.t);
}

/** What a screen reader hears when a STEP-UP or BLOCK comes in during playback. */
export function announcement(row: FeedRow): string {
  const what = `${kindLabel(row.event)} on ${row.event.accountId}, ${fmtTime(row.event.ts)}`;
  if (row.denial) return `Refused after a stop: ${what}`;
  return row.decision ? `${ACTION_LABEL[row.decision.action]} at risk ${fmtRisk(row.decision.risk)}: ${what}` : what;
}
