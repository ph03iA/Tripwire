import type { Client, Geo, TripwireEvent } from "../types.js";
import { type Db, openDb } from "./db.js";

/** Event fields copied into their own columns, in insert order. Anything else stays in `body`. */
const COLUMNS = ["success", "channel", "deviceId", "ip", "userAgent", "type", "amountMinor", "payeeId", "payeeIsNew", "merchantId"] as const;
const INSERT = `with e as (insert into events (id, ts, account_id, kind, success, channel, device_id, ip, user_agent, type, amount_minor, payee_id,
    payee_is_new, merchant_id, city, country, findings, body) values (${Array.from({ length: 18 }, (_, i) => `$${i + 1}`)}) returning device_id, account_id, ts)
  insert into device_accounts select * from e where device_id is not null
  on conflict (device_id, account_id) do update set last_ts = greatest(device_accounts.last_ts, excluded.last_ts)`;

export type LastActivity = { ts: Date; geo: Geo };

/**
 * Read-only questions agents ask about earlier events. The store never holds an event that hasn't been replayed yet.
 * An event its own decision stopped, or whose one-time code isn't passed yet, is still an attempt (failed logins, small
 * charges, devices shared across accounts) but doesn't count as something that happened: a location, a device that got
 * in, an amount paid, or a reset. Each question has its own index (schema.ts) and counts at most 1,000 of what it asks
 * for, so whoever floods an account or a device can neither slow down every event after it nor hide what came before.
 */
export type History = {
  failedLogins(accountId: string, since: string): Promise<number>;
  lastActivity(accountId: string): Promise<LastActivity | null>;
  resetSince(accountId: string, since: string, channel?: "support"): Promise<boolean>;
  /** Whether the device was used on the account. A failed login doesn't count: it doesn't show the device got in. */
  deviceSeenOnAccount(accountId: string, deviceId: string): Promise<boolean>;
  /** When the device was first used on the account, by the same measure, or null if it never was. */
  deviceFirstUsed(accountId: string, deviceId: string): Promise<Date | null>;
  otherAccountsOnDevice(deviceId: string, accountId: string, since: string): Promise<number>;
  smallCharges(accountId: string, since: string): Promise<{ count: number; merchants: string[] }>;
  medianAmount(accountId: string): Promise<{ median: number | null; count: number }>;
};

/** What a case and its pattern are measured on (L1): stored events, in order, without the answers to codes. */
export type PastEvents = {
  /** The ones with these IDs. */
  events(ids: string[]): Promise<TripwireEvent[]>;
  /**
   * What one event is measured against: its account's events in the hour up to it, an earlier one from its device on the
   * account, if there is one, and that hour's failed logins with its browser string, on any account.
   */
  nearby(at: TripwireEvent): Promise<TripwireEvent[]>;
  /** Every account's events up to one, as far back as a new pattern's matches are counted. */
  upTo(at: TripwireEvent): Promise<TripwireEvent[]>;
};

/** Each part has its own index, and at most its newest 5,000 events, so an attack that floods one can't slow down every check after it. */
const NEARBY = `seq in (
  (select seq from events where account_id = $2 and ts <= $1 and ts >= $1::timestamptz - interval '1 hour' order by ts desc limit 5000) union
  (select seq from events where account_id = $2 and device_id = $3 and ts < $1 limit 1) union
  (select seq from events where user_agent = $4 and kind = 'login' and not success and ts <= $1 and ts >= $1::timestamptz - interval '1 hour'
    order by ts desc limit 5000)) order by seq`;

const newest = (which: string) => `(select * from events where ${which} order by ts desc limit 1000) recent`;

export type EventStore = History & PastEvents & {
  db: Db;
  /** With what the agents found on it. Call after they have seen the event, so queries only ever see strictly earlier events. */
  insert(e: TripwireEvent, findings?: object[]): Promise<void>;
  /** Whether the event is held back (PRD R2): a BLOCK or a failed code stopped it, or it's still waiting for its code. */
  setRefused(eventId: string, refused: boolean): Promise<void>;
  close(): Promise<void>;
};

/** The events, and what's asked about them. `where` is as for `openDb`: without it the database is in memory, for one run. */
export async function openStore(where?: string): Promise<EventStore> {
  const db = await openDb(where);
  const one = async <T>(sql: string, params: unknown[]): Promise<T> => (await db.query<T>(sql, params))[0]!;
  const exists = async (sql: string, params: unknown[]) => (await one<{ found: boolean }>(`select exists(${sql}) as found`, params)).found;
  const past = async (which: string, params: unknown[]) =>
    (await db.query<{ body: TripwireEvent }>(`select body from events where kind <> 'step_up_result' and ${which}`, params)).map((r) => r.body);

  return {
    db,
    insert: async (e, findings = []) => void (await db.query(INSERT, row(e, findings))),
    setRefused: async (eventId, refused) => void (await db.query("update events set refused = $2 where id = $1", [eventId, refused])),
    close: () => db.close(),

    events: (ids) => past("id = any($1) order by seq", [ids]),
    async nearby(at) {
      const { deviceId = null, userAgent = null } = at as Partial<Client>; // a support contact has neither
      return past(NEARBY, [at.ts, at.accountId, deviceId, userAgent]);
    },
    // shortcut: one read of up to 50,000 events when a case closes; count a pattern's matches in SQL when a month holds more.
    upTo: async (at) => (await past("ts <= $1 and ts >= $1::timestamptz - interval '30 days' order by seq desc limit 50000", [at.ts])).reverse(),

    failedLogins: async (accountId, since) => (await one<{ n: number }>(
      `select count(*)::int as n from ${newest("account_id = $1 and ts >= $2 and kind = 'login' and not success")}`, [accountId, since])).n,

    // Failed attempts (failed logins, declined payments) don't place the user anywhere, so they don't count as activity. By time, since a live event can come late.
    lastActivity: async (accountId) => (await db.query<LastActivity>(
      `select ts, body->'geo' as geo from events where account_id = $1 and city is not null and not refused
         and not (kind = 'login' and not success) and (body->>'status') is distinct from 'declined'
         order by ts desc, seq desc limit 1`, [accountId]))[0] ?? null,

    resetSince: (accountId, since, channel) => exists(
      `select 1 from events where account_id = $1 and ts >= $2 and kind = 'password_reset' and not refused and ($3::text is null or channel = $3)`,
      [accountId, since, channel ?? null]),

    deviceSeenOnAccount: (accountId, deviceId) => exists(
      `select 1 from events where account_id = $1 and device_id = $2 and not refused and not (kind = 'login' and not success)`, [accountId, deviceId]),

    deviceFirstUsed: async (accountId, deviceId) => (await one<{ ts: Date | null }>(
      `select min(ts) as ts from events where account_id = $1 and device_id = $2 and not refused and not (kind = 'login' and not success)`,
      [accountId, deviceId])).ts,

    otherAccountsOnDevice: async (deviceId, accountId, since) => (await one<{ n: number }>(
      `select count(*)::int as n from (select 1 from device_accounts where device_id = $1 and account_id <> $2 and last_ts >= $3 limit 1000) others`,
      [deviceId, accountId, since])).n,

    // A charge without a merchant still counts as a charge, but not as another merchant.
    smallCharges: (accountId, since) => one(
      `select count(*)::int as count, coalesce(array_agg(distinct merchant_id) filter (where merchant_id is not null), '{}') as merchants
         from ${newest("account_id = $1 and ts >= $2 and type = 'card_charge' and amount_minor < 5000")}`, [accountId, since]),

    medianAmount: (accountId) => one(
      `select percentile_cont(0.5) within group (order by amount_minor) as median, count(*)::int as count
         from ${newest("account_id = $1 and kind = 'transaction' and not refused")}`, [accountId]),
  };
}

function row(e: TripwireEvent, findings: object[]): unknown[] {
  const fields = e as unknown as Record<string, unknown>;
  const geo = "geo" in e ? e.geo : undefined; // support calls carry callerGeo, which isn't where a device is
  return [e.id, e.ts, e.accountId, e.kind, ...COLUMNS.map((k) => fields[k] ?? null), geo?.city ?? null, geo?.country ?? null,
    JSON.stringify(findings), JSON.stringify(e)];
}
