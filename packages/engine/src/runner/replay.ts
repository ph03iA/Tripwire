import type { AgentContext } from "../agents/types.js";
import { generate } from "../generator/generate.js";
import type { Mcp } from "../meko/mcp.js";
import type { Wait } from "../meko/retry.js";
import { type Metrics, scoreRun } from "../metrics.js";
import { localSignals, type SignalStore } from "../signals/local.js";
import { mekoSignals, type Retrieval } from "../signals/meko.js";
import { openStore, type EventStore } from "../store/store.js";
import type { AccountProfile, Label, TripwireEvent } from "../types.js";
import { type AiRun, type Engine, type EngineParts, openEngine } from "./engine.js";
import type { Journal } from "./journal.js";
import { approvePattern } from "./promote.js";
import { type Conversations, type KnowledgeDocuments, noTrace, openTrace, type Trace } from "./trace.js";

/** One run: what the engine wrote down, and what the replay knows about the run around it. */
export type RunRecord = Journal & {
  runId: string;
  seed: number;
  meko: "off" | "dry" | "on";
  agents: "rules" | "llm"; // llm: the detection agents' models also review every event, on top of the rules (M2.5)
  status: "ok" | "failed";
  error?: string;
  startedAt: string;
  finishedAt: string;
  events: number; // stream events handled before the run ended: stored, or refused after a stop
  metrics?: Metrics; // only on a run that finished
  audit?: Audit; // R8, on every ON or dry run, failed ones included
  conversations?: Conversations;
  learning?: { datapack: string; datapackId: string }; // a learning run's own patterns datapack (R5)
  retrievals?: Retrieval[]; // every Meko search of the run, including those for events without a decision (C5)
  mekoCalls?: Record<string, number>; // attempts by tool, retries included, for the quota ledger (R7)
  commit?: string; // the code the CLI ran, from git describe (D5)
};

/** Whether the R8 audit passed: what it kept and deleted, or why it couldn't vouch for the datapack. */
export type Audit = { passed: true; kept: number; deleted: number } | { passed: false; error: string };

/** How an ON run reaches Meko; a dry run gets the in-process stand-in (meko/dry.ts). */
export type MekoRun = {
  mode: "dry" | "on";
  mcp: Mcp;
  datapacks: { signals: string; patterns: string };
  documents: KnowledgeDocuments; // the uploaded policy and playbooks, which every quote must come from
  learning?: { datapackName: string }; // learn from closed cases into datapacks.patterns, made for this run (R5)
  wait?: Wait;
  now?: () => number;
  progress?: (line: string) => void;
};

export type Stream = { seed: number; events: TripwireEvent[]; labels: Label[]; accounts: AccountProfile[] };

/**
 * Replays a seeded stream (PRD R1, R4, R6): the engine handles each event, and the replay plays the world around it.
 * OFF mode makes no Meko calls; with `meko`, signals, traces and the ledger go through Meko. Any error stops the run and
 * is recorded, never swallowed: a partial run must not pass for a complete one.
 */
export const replay = (seed: number) => replayStream({ seed, ...generate(seed) });

export async function replayStream({ seed, events, labels, accounts }: Stream, meko?: MekoRun, ai?: AiRun): Promise<RunRecord> {
  const record = newRecord(seed, meko?.mode ?? "off", ai);
  let store: EventStore | undefined;
  let session: Session | undefined;
  let engine: Engine | undefined;
  try {
    assertInTimeOrder(events);
    const label = labelLookup(labels, events);
    const profile = profileLookup(accounts, events);
    session = await sessionFor(meko, record.runId);
    store = await openStore();
    engine = await openEngine({ mode: "enforce", store, signals: session.signals, trace: session.trace, profile, uaShare: browserShares(accounts), ai,
      learning: learningIn(meko, session.trace, record.runId) });
    const world = worldAround(engine, label);
    for (const e of events) {
      await world.play(e);
      record.events++;
    }
    await engine.finish();
    await world.reportLosses(Infinity); // the ones a customer reports after the stream ends
    Object.assign(record, await engine.journal());
    record.metrics = scoreRun({ decisions: record.decisions, coded: codedIds(record), refused: refusedIds(record) }, events, labels);
  } catch (err) {
    fail(record, err);
    await engine?.journal().then((written) => Object.assign(record, written), () => {}); // up to the event that failed, if the store still answers
  } finally {
    await auditInto(record, session);
    await store?.close().catch((err: unknown) => fail(record, err));
    if (meko) Object.assign(record, mekoFields(meko, session));
    record.finishedAt = new Date().toISOString();
  }
  return record;
}

const DAY_MS = 24 * 60 * 60_000;
/**
 * The world's answer to a one-time code: it goes to the registered phone, which the real owner holds and an attacker
 * doesn't. No scenario gives the attacker the phone yet; one that did would pass here.
 */
const otpPasses = (label: Label) => !label.attack;

/**
 * The world around the engine (PRD R3), played from the labels, which nothing else in a run reads: it answers each
 * one-time code, and a takeover's payment that went through is reported lost a simulated day later, as a chargeback would.
 */
export function worldAround(engine: Pick<Engine, "handle" | "resolve" | "lost">, label: (id: string) => Label) {
  const lost: { id: string; reportedAt: number }[] = []; // in time order, until each is reported
  async function reportLosses(now: number) {
    while (lost.length > 0 && lost[0]!.reportedAt <= now) {
      const { id, reportedAt } = lost.shift()!;
      await engine.lost(id, new Date(reportedAt).toISOString());
    }
  }
  return {
    reportLosses,
    async play(e: TripwireEvent) {
      await reportLosses(Date.parse(e.ts));
      let answer = await engine.handle(e);
      if (answer === "STEP_UP") answer = await engine.resolve(e.id, otpPasses(label(e.id)));
      if (answer === "ALLOW" && label(e.id).takeoverStep) lost.push({ id: e.id, reportedAt: Date.parse(e.ts) + DAY_MS });
    },
  };
}

/** A learning run (R5) files its drafts in its own patterns datapack, promotes each approved pattern there (L4), and searches it. */
function learningIn(meko: MekoRun | undefined, trace: Trace, runId: string): EngineParts["learning"] {
  if (!meko?.learning) return undefined;
  return { file: trace.artifact, search: trace.patterns, progress: meko.progress, approve: (accountId, text) =>
    approvePattern(meko.mcp, { datapackId: meko.datapacks.patterns, runId, accountId, text, wait: meko.wait }) };
}

/** What an ON or dry run adds to its record: the conversations, every search, the Meko calls, and a learning run's datapack. */
function mekoFields(meko: MekoRun, session: Session | undefined): Partial<RunRecord> {
  return { conversations: session?.trace.conversations(), retrievals: session?.trace.retrievals(), mekoCalls: Object.fromEntries(meko.mcp.calls),
    ...(meko.learning && { learning: { datapack: meko.learning.datapackName, datapackId: meko.datapacks.patterns } }) };
}

function newRecord(seed: number, mode: RunRecord["meko"], ai: AiRun | undefined): RunRecord {
  const startedAt = new Date().toISOString(); // wall clock for the record only; decisions use event time
  const agents = ai ? "llm" : "rules";
  return { runId: `${seed}-${mode}${ai ? "-llm" : ""}-${startedAt.replace(/[:.]/g, "-")}`, seed, meko: mode, agents, status: "ok", startedAt,
    finishedAt: startedAt, events: 0, findings: [], signals: [], decisions: [], denied: [], stepUps: [] };
}

type Session = { trace: Trace; signals: SignalStore; finish(): Promise<{ kept: number; deleted: number } | undefined> };

/**
 * R8: the audit runs after a failed run too, so nothing Meko mined from its turns stays behind. A failed run keeps its
 * first error, and the record says whether the cleanup worked.
 */
async function auditInto(record: RunRecord, session: Session | undefined) {
  try {
    const audit = await session?.finish();
    if (audit) record.audit = { passed: true, ...audit };
  } catch (err) {
    record.audit = { passed: false, error: err instanceof Error ? err.message : String(err) };
    fail(record, err);
  }
}

/** OFF mode keeps signals in process and traces nothing; ON and dry runs go through Meko, then end with the R8 audit. */
async function sessionFor(meko: MekoRun | undefined, runId: string): Promise<Session> {
  if (!meko) return { trace: noTrace, signals: localSignals(), finish: async () => undefined };
  const trace = await openTrace({ ...meko, runId });
  const signals = mekoSignals({ mcp: meko.mcp, datapackId: meko.datapacks.signals, run: trace.run, aiSignals: trace.aiSignals, caseFor: trace.caseFor, log: trace.log,
    wait: meko.wait, now: meko.now });
  return { trace, signals, finish: () => trace.finish(signals.trusted) };
}

/** Events the runner sent a one-time code for (`<event id>-otp`): each STEP-UP's, and each asked at the door after a stop. */
function codedIds(record: RunRecord): Set<string> {
  return new Set(record.stepUps.map((s) => s.id.replace(/-otp$/, "")));
}

/** Events that never went through: refused after a stop, blocked, or stopped at their step-up. */
function refusedIds(record: RunRecord): Set<string> {
  const stopped = record.decisions.filter((d) => d.outcome === "blocked" || d.outcome === "failed");
  return new Set([...record.denied.map((d) => d.eventId), ...stopped.map((d) => d.eventId)]);
}

/** Keeps the first error: later ones (a close after a failure, say) are consequences. A failed run carries no metrics. */
function fail(record: RunRecord, err: unknown) {
  delete record.metrics;
  if (record.status === "failed") return;
  record.status = "failed";
  record.error = err instanceof Error ? err.message : String(err);
}

/** Agents may only see the past, so the stream must be in time order. Equal times keep their input order. */
function assertInTimeOrder(events: TripwireEvent[]) {
  let previous = -Infinity;
  for (const e of events) {
    const t = Date.parse(e.ts);
    if (Number.isNaN(t)) throw new Error(`event ${e.id} has an invalid timestamp "${e.ts}"`);
    if (t < previous) throw new Error(`event ${e.id} at ${e.ts} is earlier than the event before it; the stream must be in time order`);
    previous = t;
  }
}

/** The runner answers step-ups from the labels (R3), so every event needs one. */
function labelLookup(labels: Label[], events: TripwireEvent[]): (id: string) => Label {
  const byId = new Map(labels.map((l) => [l.eventId, l]));
  const missing = events.find((e) => !byId.has(e.id));
  if (missing) throw new Error(`event ${missing.id} has no label`);
  return (id) => byId.get(id)!;
}

/** Every event's account must have a profile: a missing one means the input is broken, not that the account is new. */
function profileLookup(accounts: AccountProfile[], events: TripwireEvent[]): AgentContext["profile"] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const missing = events.find((e) => !byId.has(e.accountId));
  if (missing) throw new Error(`event ${missing.id} names ${missing.accountId}, which has no profile`);
  return (id) => byId.get(id);
}

/** Share of all known devices that use each browser string. */
export function browserShares(accounts: AccountProfile[]): AgentContext["uaShare"] {
  const devices = accounts.flatMap((a) => a.knownDevices);
  const counts = new Map<string, number>();
  for (const d of devices) counts.set(d.userAgent, (counts.get(d.userAgent) ?? 0) + 1);
  return (ua) => (counts.get(ua) ?? 0) / devices.length;
}
