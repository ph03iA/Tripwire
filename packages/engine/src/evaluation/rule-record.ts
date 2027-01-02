import { STEP_UP_AT } from "../agents/decision.js";
import { mekoDatabase } from "../config.js";
import type { Decision } from "../runner/journal.js";
import type { RunRecord } from "../runner/replay.js";
import { type Db, openDb, transaction } from "../store/db.js";

/**
 * Each rule's record over the live runs (PRD R9): the codes it asked real customers for, and the stops it was behind. A
 * live run's decisions go to the signals datapack's own Postgres (Meko's AMP) once it's over, beside the traces they
 * point to. No run reads them, so they change no decision and teach the next run nothing (R5).
 */
const TABLES = [
  `create table runs (
  id text primary key,
  seed integer not null, agents text not null, started_at timestamptz not null,
  commit text -- the code it ran on (D5)
);
create table decisions (
  run_id text not null references runs, event_id text not null,
  ts timestamptz not null, action text not null, outcome text not null, risk double precision not null,
  evidence jsonb not null, -- what it weighed: [{"rule", "score"}]
  conversation_id text, -- the Meko conversation that holds its trace (C4)
  primary key (run_id, event_id)
);`,
];

/** The record, open for one use: the datapack's, by its address, or without one a Postgres in this process that's gone afterwards. */
export async function withRecord<T>(where: string | undefined, use: (db: Db) => Promise<T>): Promise<T> {
  const db = await openDb(where, TABLES);
  try {
    return await use(db);
  } finally {
    await db.close();
  }
}

/** Files a run's decisions, all of them or none. A run that's there already stays as it is. */
export async function file(db: Db, r: RunRecord): Promise<void> {
  const scores = new Map(r.signals.map((s) => [`${s.eventId}/${s.ruleId}`, s.score]));
  const rows = r.decisions.map((d) => ({ event_id: d.eventId, ts: d.ts, action: d.action, outcome: d.outcome, risk: d.risk, evidence: weighed(d, scores),
    conversation_id: d.conversationId }));
  await transaction(db, async () => {
    await db.query("insert into runs (id, seed, agents, started_at, commit) values ($1, $2, $3, $4, $5) on conflict do nothing",
      [r.runId, r.seed, r.agents, r.startedAt, r.commit ?? null]);
    await db.query(`insert into decisions (run_id, event_id, ts, action, outcome, risk, evidence, conversation_id)
      select $1, d.* from jsonb_to_recordset($2::jsonb) as d(event_id text, ts timestamptz, action text, outcome text, risk double precision, evidence jsonb,
        conversation_id text) on conflict do nothing`, [r.runId, JSON.stringify(rows)]);
  });
}

/** The rules behind a decision, each with the score it was weighed at: a boost after a loss included (L7). */
const weighed = (d: Decision, scores: Map<string, number>) => d.signalsUsed.map((key) => {
  const score = d.boosted?.[key] ?? scores.get(key);
  if (score === undefined) throw new Error(`the decision on ${d.eventId} weighs ${key}, which isn't among its run's signals`);
  return { rule: key.split("/")[1], score };
});

/** Each seed's newest live run with the rules agents. A seed that ran again counts once, or its customers would count twice. */
const COUNTED = `with counted as (
  select seed, decisions.* from decisions
  join (select distinct on (seed) id, seed from runs where agents = 'rules' order by seed, started_at desc) newest on run_id = id
)`;

export type Answer = {
  seeds: number[];
  decisions: number;
  customers: number; // codes that were passed, and only the phone's owner passes one
  stops: number; // codes that were failed, and blocks
  rules: { rule: string; customers: number; needed: number; stops: number }[]; // a decision with several rules counts for each
};

/**
 * What each rule did over the runs that count. `needed`: without it, the risk would have stayed under what asks for a code.
 * shortcut: a rule boosted all the way to 1 hides what the others add up to, and never looks needed. None has been yet; keep the product of the others if one is.
 */
export async function ask(db: Db): Promise<Answer> {
  const [total] = await db.query<Omit<Answer, "rules">>(`${COUNTED}
    select coalesce(array_agg(distinct seed order by seed), '{}') as seeds, count(*)::int as decisions,
      count(*) filter (where outcome = 'passed')::int as customers, count(*) filter (where outcome in ('failed', 'blocked'))::int as stops
    from counted`);
  const rules = await db.query<Answer["rules"][number]>(`${COUNTED}
    select rule, count(*) filter (where outcome = 'passed')::int as customers,
      count(*) filter (where outcome = 'passed' and 1 - risk > (1 - $1::double precision) * (1 - score) + 1e-6)::int as needed, -- risk is rounded to 6 places
      count(*) filter (where outcome in ('failed', 'blocked'))::int as stops
    from counted, jsonb_to_recordset(evidence) as weighed(rule text, score double precision)
    where action <> 'ALLOW' group by rule order by customers desc, rule`, [STEP_UP_AT]);
  return { ...total!, rules };
}

export function render({ seeds, decisions, customers, stops, rules }: Answer): string {
  return [
    `Live runs with the rules agents on ${seeds.length} seeds (${seeds.join(", ")}): ${decisions} decisions, ${customers} codes that customers passed, ${stops} stops.`,
    "",
    "| Rule behind the decision | Codes customers passed | Not asked without it | Stops: a failed code or a block |",
    "| --- | --- | --- | --- |",
    ...rules.map((r) => `| \`${r.rule}\` | ${r.customers} | ${r.needed} | ${r.stops} |`),
  ].join("\n");
}

/**
 * What becomes of a finished run's decisions, in a line for the CLI. OFF opens nothing. A dry run files them in a Postgres
 * in this process, to rehearse it, and a live one in the datapack's. The run is over and saved by now, so whatever goes
 * wrong here is said, and changes nothing about it.
 */
export async function fileFinished(r: RunRecord, address = mekoDatabase): Promise<string | undefined> {
  if (r.meko === "off") return undefined;
  const live = r.meko === "on";
  try {
    await withRecord(live ? address() : undefined, (db) => file(db, r));
    return `${r.decisions.length} decisions filed in ${live ? "Meko's Postgres: npm run rule-record -- --meko on reads them" : "a Postgres in this process, as a live run files them in Meko's"}`;
  } catch (err) {
    const { message, code } = err as NodeJS.ErrnoException;
    const why = message || code; // a server with several addresses, all refusing, leaves only a code
    return live ? `decisions NOT filed in Meko's Postgres: ${why}. Once that's fixed, npm run rule-record -- --meko on <the run's file> files them`
      : `decisions NOT filed, and a live run's wouldn't be either: ${why}`;
  }
}
