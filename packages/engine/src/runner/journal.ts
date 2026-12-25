import { createHash } from "node:crypto";
import type { Action, Trigger } from "../agents/decision.js";
import type { Finding } from "../agents/types.js";
import type { TokenUsage } from "../llm/client.js";
import type { Retrieval } from "../signals/meko.js";
import type { Db } from "../store/db.js";
import type { AgentName, RiskSignal, StepUpResultEvent, TripwireEvent } from "../types.js";
import type { Boost } from "./boosts.js";
import type { Case } from "./cases.js";
import type { Denial } from "./outcomes.js";
import type { Review } from "./review.js";
import type { Quote } from "./trace.js";

export type RunFinding = Finding & { agent: AgentName; eventId: string };

/**
 * What became of a reviewed event: allowed, through or stopped at its step-up, blocked, refused because nobody answered
 * its code, or only watched: it called for a code or a stop, and got neither in its mode, or as a failed login (P4).
 */
export type Outcome = "allowed" | "passed" | "failed" | "blocked" | "unanswered" | "watched";

/** One decision and why (PRD C3). OFF mode has no quotes, retrievals or trace. */
export type Decision = {
  eventId: string;
  accountId: string;
  ts: string;
  trigger: Trigger;
  action: Action;
  risk: number;
  capped: boolean;
  signalsUsed: string[]; // "<eventId>/<ruleId>" of the strongest signal of each type
  boosted?: Record<string, number>; // those of a rule a loss had boosted (L7), with the score they were weighed at
  rulesApplied: string[]; // the rules behind those signals, then the policy rule
  reasoning: string;
  quotes: Quote[]; // the playbook and policy passages, on a STEP-UP or BLOCK (C3)
  missingQuotes?: ("playbook" | "policy")[]; // a required passage that no search returned from its document
  retrievals: Retrieval[]; // every Meko search made for the event
  conversationId?: string; // the account's case, which holds the trace turn (C4)
  outcome: Outcome;
  recovery?: { eventId: string; passed: boolean }; // a stop's: the code its device got when it came back (R2). Passed, the stop was a mistake
  latencyMs: number; // wall time, searches included; reported only: no decision reads the clock
  // llm mode (M2.5): who decided, what the rules alone decided, and every guardrail or fallback that shaped it.
  decidedBy?: string; // the model, or "rules" when no model decided (the reason is in guardrails)
  rules?: { action: Action; risk: number };
  guardrails?: string[];
  needMore?: { entity: string; found: number }; // the one extra search the model asked for, and how many signals it added
  modelCalls?: number;
  tokens?: TokenUsage;
};

/** What the engine wrote down, in order: the part of a run's record that comes from it. */
export type Journal = {
  findings: RunFinding[]; // every finding on a stored event, shared or not
  signals: RiskSignal[]; // the shared ones (score ≥ 0.4)
  decisions: Decision[]; // each once its outcome is known
  denied: Denial[]; // refused after a stop (R2): never scored or stored
  stepUps: StepUpResultEvent[]; // the answer to each one-time code (R3): every STEP-UP's, and each asked at the door after a stop (R2)
  reviews?: Review[]; // llm mode: every batch the agents' models reviewed, who answered, and what it added
  cases?: Case[]; // a learning run's closed cases: each one's draft, its review, and its artifacts' hashes (L1–L4)
  boosts?: Boost[]; // a learning run's rules boosted after a loss, and the passed code that undid each boost (L7)
};

/** A line of the log (P5): who approved, rejected, proved or retired a pattern, or reopened a lock, and why. Lines are only ever added. */
export type LogLine = {
  by: string; // an analyst, or Tripwire itself, from evidence
  did: "approved" | "rejected" | "proved" | "retired" | "reopened";
  accountId: string; // whose case it is, or where the device was stopped
  eventId: string; // the event it's about: what closed the case, the match whose code was answered, or the stop behind the lock
  deviceId?: string; // the locked one
  reason?: string;
};

/**
 * The engine's journal (PRD P2), in the same database as the events, so a restart finds it. Findings are written with
 * their event, and a code's answer is an event of its own.
 */
export function openJournal(db: Db) {
  const bodies = async <T>(which: string, params?: unknown[]) => (await db.query<{ body: T }>(`select body from ${which}`, params)).map((r) => r.body);
  const decision = async (eventId: string) => (await bodies<Decision>("decisions where event_id = $1", [eventId]))[0];
  return {
    async signals(added: RiskSignal[]) {
      for (const s of added) {
        await db.query("insert into signals (event_id, rule_id, score, ts, account_id, device_id, ip, payee_id, body) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [s.eventId, s.ruleId, s.score, s.ts, s.accountId, s.entities.deviceId ?? null, s.entities.ip ?? null, s.entities.payeeId ?? null, JSON.stringify(s)]);
      }
    },
    signalsOn: (events: TripwireEvent[]) => bodies<RiskSignal>("signals where event_id = any($1) order by n", [events.map((e) => e.id)]),
    /** With the event itself, which is stored nowhere else. */
    denied: async (d: Denial, e: TripwireEvent) => void (await db.query("insert into denials (event_id, account_id, body, event) values ($1, $2, $3, $4)",
      [d.eventId, d.accountId, JSON.stringify(d), JSON.stringify(e)])),
    denial: async (eventId: string) => (await db.query<{ denial: Denial; e: TripwireEvent }>("select body as denial, event as e from denials where event_id = $1", [eventId]))[0],
    decided: async (d: Decision) => void (await db.query("insert into decisions (event_id, account_id, ts, action, outcome, body) values ($1, $2, $3, $4, $5, $6)",
      [d.eventId, d.accountId, d.ts, d.action, d.outcome, JSON.stringify(d)])),
    decision,
    /** The code a stopped device got when it came back says whether the stop was right (R2). A stop at the door has no decision to say it on. */
    async recovered(stopId: string, recovery: NonNullable<Decision["recovery"]>) {
      const stop = await decision(stopId);
      if (stop) await db.query("update decisions set body = $2 where event_id = $1", [stopId, JSON.stringify({ ...stop, recovery })]);
    },
    log: async (line: LogLine) => void (await db.query("insert into review_log (account_id, event_id, body) values ($1, $2, $3)", [line.accountId, line.eventId, JSON.stringify(line)])),
    /** A learning service's drafts and reports (L2), every version of them. Returns the text's SHA-256, as Meko does for a run's. */
    async artifact(accountId: string, filename: string, contentType: string, text: string): Promise<string> {
      const sha256 = createHash("sha256").update(text).digest("hex");
      await db.query("insert into artifacts (account_id, filename, content_type, sha256, body) values ($1, $2, $3, $4, $5)", [accountId, filename, contentType, sha256, text]);
      return sha256;
    },
    async read(): Promise<Journal> {
      const findings = await db.query<{ findings: RunFinding[] }>("select findings from events where kind <> 'step_up_result' order by seq");
      return { findings: findings.flatMap((r) => r.findings), signals: await bodies("signals order by n"), decisions: await bodies("decisions order by n"),
        denied: await bodies("denials order by n"), stepUps: await bodies("events where kind = 'step_up_result' order by seq") };
    },
  };
}
export type JournalStore = ReturnType<typeof openJournal>;
