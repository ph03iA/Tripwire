import type { Action, AgentName, Decision, Denial, Label, RunFinding, TripwireEvent } from "../engine";
import { patternBehind } from "./anatomy";
import { chains, type Chain } from "./chains";
import { ACTION_LABEL, AGENTS, fmtRisk, fmtTime, kindLabel } from "./format";
import { patternBook } from "./patterns";
import { eventsUpTo, signalKey, type RunIndex } from "./run";

export type ActionFilter = "all" | "flagged" | Action;
export type FeedFilter = { action: ActionFilter; agent?: AgentName };
/** One event as the run saw it, with its ground truth beside it for the views that show it. */
export type FeedRow = { event: TripwireEvent; decision?: Decision; denial?: Denial; waiting?: boolean; findings: RunFinding[]; label?: Label };
/** A mark on the playback strip: a decision, or an event refused at the door after a stop. */
export type Tick = { t: number; eventId: string; action: Action | "REFUSED"; risk: number };

export const rowOf = (run: RunIndex, e: TripwireEvent): FeedRow => ({
  event: e,
  decision: run.decision.get(e.id),
  denial: run.denial.get(e.id),
  waiting: run.waiting?.has(e.id),
  findings: run.findings.get(e.id) ?? [],
  label: run.label.get(e.id),
});

const ACTION_TEST: Record<ActionFilter, (r: FeedRow) => boolean> = {
  all: () => true,
  flagged: (r) => r.waiting === true || r.denial !== undefined || (r.decision !== undefined && r.decision.action !== "ALLOW"),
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

/** A moment that tells the run (U6): a chain's stop or takeover at its event, or the approval of a pattern that a later event matched. */
export type Chapter = { t: number; kind: Tick["action"] | "TAKEN" | "APPROVED"; title: string; eventId?: string };

/** The run's chapters in time order: each chain's stop or takeover, and on a learning run each approval of a pattern that later matched. */
export function chapters(run: RunIndex): Chapter[] {
  const all = chains(run);
  const owner = (accountId: string) => all.find((c) => c.victim === accountId)?.chainId ?? accountId; // a case is named by its chain
  const approvals = (patternBook(run)?.approved ?? []).flatMap(({ case: k, matches }): Chapter[] =>
    k.review && matches.length > 0 ? [{ t: Date.parse(k.review.at), kind: "APPROVED", title: `${owner(k.accountId)}'s pattern approved` }] : []);
  return [...all.flatMap((c) => outcome(run, c, owner)), ...approvals].sort((a, b) => a.t - b.t);
}

/** Where a chain ended: the decision (or the refusal at the door) that stopped it, or the first event of the takeover. */
function outcome(run: RunIndex, c: Chain, owner: (accountId: string) => string): Chapter[] {
  const r = c.result;
  const eventId = r.prevented ? c.stopEventId : c.steps.find((s) => s.state === "taken")?.eventIds[0];
  if (!eventId) return [];
  const t = Date.parse(run.event.get(eventId)!.ts);
  const of = `of ${c.steps.length}`;
  if (!r.prevented) return [{ t, eventId, kind: "TAKEN", title: `${c.chainId} taken · phase ${r.takeoverPhase} ${of}` }];
  const pattern = patternBehind(run, eventId);
  const by = pattern ? `, by ${owner(pattern.case.accountId)}'s pattern` : "";
  return [{ t, eventId, kind: run.decision.get(eventId)?.action ?? "REFUSED", title: `${c.chainId} stopped · phase ${r.stoppedAt} ${of}${by}` }];
}

/** The newest STEP-UP, BLOCK or refusal after `from` and up to `to`: what playback announces. */
export function newestAlert(all: Tick[], from: number, to: number): Tick | undefined {
  return all.findLast((k) => k.action !== "ALLOW" && k.t > from && k.t <= to);
}

export type AgentScore = { agent: AgentName; score: number; type: RunFinding["type"]; shared: boolean };

/** Each agent's strongest finding on the event, in the agents' order, and whether it was shared as a signal. */
export function agentScores(run: RunIndex, row: FeedRow): AgentScore[] {
  return AGENTS.flatMap((agent) => {
    const top = row.findings.filter((f) => f.agent === agent).sort((a, b) => b.score - a.score)[0];
    return top ? [{ agent, score: top.score, type: top.type, shared: run.signal.has(signalKey(top)) }] : [];
  });
}

/** What a screen reader hears when a STEP-UP or BLOCK comes in during playback. */
export function announcement(row: FeedRow): string {
  const what = `${kindLabel(row.event)} on ${row.event.accountId}, ${fmtTime(row.event.ts)}`;
  if (row.denial) return `Refused after a stop: ${what}`;
  return row.decision ? `${ACTION_LABEL[row.decision.action]} at risk ${fmtRisk(row.decision.risk)}: ${what}` : what;
}
