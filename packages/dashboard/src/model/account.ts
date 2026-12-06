import type { AccountProfile, Action, AgentName, Label, Outcome, RunFinding, SignalType, TripwireEvent } from "../engine";
import { rowOf, type FeedRow } from "./feed";
import { AGENTS } from "./format";
import { signalKey, type RunIndex } from "./run";

export type LaneMark = { eventId: string; t: number; score: number; ruleId: string; type: SignalType; evidence: string; memoryId?: string; shared: boolean };
export type Lane = { agent: AgentName; marks: LaneMark[] };
export type DecisionMark = { eventId: string; t: number; action: Action; risk: number; outcome: Outcome };
export type TruthMark = { eventId: string; t: number; chainId: string; step: number; role: Label["role"]; takeover: boolean };
export type AccountView = {
  accountId: string;
  profile?: AccountProfile;
  domain: [number, number]; // the time axis: where its findings, decisions and planted steps are (else all its events), padded
  rows: FeedRow[]; // oldest first
  lanes: Lane[]; // the four agents' findings, in a fixed order
  decisions: DecisionMark[];
  refused: { eventId: string; t: number }[];
  truth: TruthMark[]; // the planted attack steps: never seen by the agents
  chains: string[];
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (e: TripwireEvent) => Date.parse(e.ts);

/** One account's events on one time axis: what each agent found, what was decided, and the ground truth apart (U2). */
export function accountView(run: RunIndex, accountId: string): AccountView | undefined {
  const events = run.eventsOf.get(accountId);
  if (!events?.length) return undefined;
  const rows = events.map((e) => rowOf(run, e));
  const truth = rows.flatMap((r) => (r.label?.attack && r.label.chainId ? [truthOf(r.event, r.label)] : []));
  const lanes = AGENTS.map((agent) => ({ agent, marks: rows.flatMap((r) => r.findings.filter((f) => f.agent === agent).map((f) => markOf(run, r.event, f))) }));
  const decisions = rows.flatMap((r) => (r.decision ? [{ eventId: r.event.id, t: at(r.event), action: r.decision.action, risk: r.decision.risk, outcome: r.decision.outcome }] : []));
  const refused = rows.filter((r) => r.denial).map((r) => ({ eventId: r.event.id, t: at(r.event) }));
  // A customer's two weeks would squeeze an attack into one spike: the axis spans what there is to see.
  const marked = [...lanes.flatMap((l) => l.marks), ...decisions, ...refused, ...truth].map((m) => m.t);
  return {
    accountId,
    profile: run.account.get(accountId),
    domain: domainOf(marked.length > 0 ? marked : events.map(at)),
    rows,
    lanes,
    decisions,
    refused,
    truth,
    chains: [...new Set(truth.map((m) => m.chainId))],
  };
}

function markOf(run: RunIndex, e: TripwireEvent, f: RunFinding): LaneMark {
  const shared = run.signal.get(signalKey({ eventId: e.id, ruleId: f.ruleId }));
  return { eventId: e.id, t: at(e), score: f.score, ruleId: f.ruleId, type: f.type, evidence: f.evidence, shared: shared !== undefined,
    ...(shared?.memoryId ? { memoryId: shared.memoryId } : {}) };
}

const truthOf = (e: TripwireEvent, l: Label): TruthMark =>
  ({ eventId: e.id, t: at(e), chainId: l.chainId!, step: l.step ?? 0, role: l.role, takeover: l.takeoverStep === true });

/** The account's span, padded so no mark sits on the edge: at least an hour wide, as an attack's phases are minutes apart. */
export function domainOf(times: number[]): [number, number] {
  const [lo, hi] = [Math.min(...times), Math.max(...times)];
  const half = Math.max(HOUR / 2, (hi - lo) / 2 + Math.max(10 * MINUTE, (hi - lo) * 0.04));
  const mid = (lo + hi) / 2;
  return [mid - half, mid + half];
}
