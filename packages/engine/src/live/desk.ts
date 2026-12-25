import { hasClient } from "../agents/types.js";
import type { Case } from "../runner/cases.js";
import type { Decision, Journal, LogLine, RunFinding } from "../runner/journal.js";
import type { Denial, Lock } from "../runner/outcomes.js";
import type { Db } from "../store/db.js";
import type { AccountProfile, TripwireEvent } from "../types.js";

/** Part of what's on record, for one page: some events, with everything Tripwire found and decided on them. */
export type Slice = Journal & {
  events: TripwireEvent[];
  accounts: AccountProfile[]; // whose events they are
  matches: Record<string, string>; // event → the account whose case's pattern it matched
  waiting: string[]; // the events whose one-time code nobody has answered yet, so their decisions aren't on record
};
export type Logged = LogLine & { at: string };
/** A customer: `locks` are the stopped devices that were seen on the account or stopped on it. */
export type AccountSlice = Slice & { locks: (Lock & { deviceId: string })[]; log: Logged[] };
/** An event, and the ones its decision rests on. */
export type EventSlice = Slice & { log: Logged[] };

/** The newest of whatever a page lists. Events wait while the desk reads, so it never reads much. */
const NEWEST = 100;
const EXAMPLES = 5; // of the events a pattern would have matched

/** What analysts see of a live service (PRD P5), straight from its database. The dashboard draws each slice as it draws a run. */
export function openDesk(db: Db) {
  const bodies = async <T>(which: string, params: unknown[]) => (await db.query<{ body: T }>(`select body from ${which}`, params)).map((r) => r.body);
  const ids = async (which: string, params: unknown[]) => (await db.query<{ id: string }>(`select ${which}`, params)).map((r) => r.id);
  const logged = async (which: string, params: unknown[]): Promise<Logged[]> =>
    (await db.query<{ at: Date; body: LogLine }>(`select at, body from review_log ${which}`, params)).map((r) => ({ ...r.body, at: r.at.toISOString() }));

  /** These events and cases, with the cases whose patterns the events matched and the events that closed the cases. */
  async function slice(wanted: string[], listed: Case[]): Promise<Slice> {
    const matches = await db.query<{ id: string; body: string }>("select id, body from pattern_matches where id = any($1)", [wanted]);
    const matched = await bodies<Case>("cases where id = any($1)", [matches.map((r) => r.body)]);
    const cases = [...listed, ...matched.filter((k) => !listed.some((l) => l.accountId === k.accountId))];
    const these = [[...wanted, ...cases.map((k) => k.closedBy)]];
    // An event is stored, or refused at the door, or waits there for its code. A stored one can wait for its code too.
    const stored = await db.query<{ body: TripwireEvent; findings: RunFinding[] }>("select body, findings from events where id = any($1)", these);
    const refused = await db.query<{ denial: Denial; event: TripwireEvent }>("select body as denial, event from denials where event_id = any($1)", these);
    const waiting = await bodies<{ e: TripwireEvent }>("waiting_codes where id = any($1)", these);
    const events = [...new Map([...waiting.map((r) => r.e), ...refused.map((r) => r.event), ...stored.map((r) => r.body)].map((e) => [e.id, e])).values()];
    return {
      events,
      accounts: await bodies("accounts where id = any($1)", [events.map((e) => e.accountId)]),
      findings: stored.flatMap((r) => r.findings),
      signals: await bodies("signals where event_id = any($1)", these),
      decisions: await bodies("decisions where event_id = any($1)", these),
      denied: refused.map((r) => r.denial),
      stepUps: [],
      cases,
      matches: Object.fromEntries(matches.map((r) => [r.id, r.body])),
      waiting: waiting.map((r) => r.e.id),
    };
  }

  return {
    /** The latest codes, blocks and refusals, with the codes nobody has answered yet, and the cases: those waiting for a person first. */
    async home(): Promise<Slice> {
      const flagged = await ids("event_id as id from decisions where action <> 'ALLOW' order by n desc limit $1", [NEWEST]);
      const refused = await ids("event_id as id from denials order by n desc limit $1", [NEWEST]);
      const waiting = await ids("id from waiting_codes order by n desc limit $1", [NEWEST]);
      return slice([...flagged, ...refused, ...waiting], await bodies("cases order by (body->>'status' = 'draft') desc, n desc limit $1", [NEWEST]));
    },
    async account(id: string): Promise<AccountSlice | undefined> {
      const accounts = await bodies<AccountProfile>("accounts where id = $1", [id]);
      if (accounts.length === 0) return undefined;
      const newest = await ids("id from events where account_id = $1 and kind <> 'step_up_result' order by ts desc limit $2", [id, NEWEST]);
      const refused = await ids("event_id as id from denials where account_id = $1 order by n desc limit $2", [id, NEWEST]);
      const waiting = await ids("id from waiting_codes where body->'e'->>'accountId' = $1 order by n desc limit $2", [id, NEWEST]);
      const own = await bodies<Case>("cases where id = $1", [id]);
      const part = await slice([...newest, ...refused, ...waiting, ...own.flatMap((k) => k.wouldHaveMatched.slice(0, EXAMPLES))], own);
      const seen = part.events.filter((e) => e.accountId === id).filter(hasClient).map((e) => e.deviceId);
      const locks = await db.query<{ id: string; body: Lock }>("select id, body from locked_devices where body->>'accountId' = $1 or id = any($2) order by n desc", [id, seen]);
      return { ...part, accounts: [...accounts, ...part.accounts.filter((a) => a.id !== id)], locks: locks.map((r) => ({ ...r.body, deviceId: r.id })),
        log: await logged("where account_id = $1 order by n desc limit $2", [id, NEWEST]) };
    },
    async event(id: string): Promise<EventSlice | undefined> {
      const [decision] = await bodies<Decision>("decisions where event_id = $1", [id]);
      const part = await slice([id, ...(decision?.signalsUsed ?? []).map((key) => key.slice(0, key.indexOf("/")))], []);
      return part.events.some((e) => e.id === id) ? { ...part, log: await logged("where event_id = $1 order by n desc limit $2", [id, NEWEST]) } : undefined;
    },
    log: () => logged("order by n desc limit $1", [2 * NEWEST]),
  };
}
export type Desk = ReturnType<typeof openDesk>;
