/** Small state the engine keeps in memory too (`SavedMap`): an ID, and its value as written. */
const SAVED = ["locked_devices", "locked_accounts", "verified_devices", "waiting_codes", "codes", "losses", "cases", "pattern_matches", "boosts"];

/**
 * The database's versions, in order. Each is applied once, in its own transaction. One that has been released is never
 * edited: a change is a new one at the end. Bodies are `json`, not `jsonb`, so a record reads back exactly as written.
 */
export const MIGRATIONS = [
  `create table events (
  seq bigint generated always as identity primary key,
  id text unique not null,
  ts timestamptz not null,
  account_id text not null,
  kind text not null,
  success boolean, channel text,
  device_id text, ip text, user_agent text,
  type text, amount_minor bigint, payee_id text, payee_is_new boolean, merchant_id text,
  city text, country text,
  refused boolean not null default false, -- stopped by its own decision, or its code isn't passed yet: an attempt, not history
  findings json not null, -- what the agents found on it, shared or not
  body json not null
);
create index events_ts on events (ts);
create index events_account_ts on events (account_id, ts);
create index events_device_ts on events (device_id, ts);

create table signals (
  n bigint generated always as identity primary key,
  event_id text not null, rule_id text not null, score double precision not null,
  ts timestamptz not null,
  account_id text not null, device_id text, ip text, payee_id text,
  body json not null,
  unique (event_id, rule_id)
);
create index signals_account_ts on signals (account_id, ts);
create index signals_device_ts on signals (device_id, ts);
create index signals_ip_ts on signals (ip, ts);
create index signals_payee_ts on signals (payee_id, ts);

create table decisions (
  n bigint generated always as identity primary key,
  event_id text unique not null, account_id text not null, ts timestamptz not null, action text not null, outcome text not null,
  body json not null
);
create table denials ( -- events refused at the door, which are never stored as events
  n bigint generated always as identity primary key,
  event_id text unique not null, account_id text not null,
  body json not null
);
create table artifacts ( -- case drafts and reports: every version, by its hash
  n bigint generated always as identity primary key,
  account_id text not null, filename text not null, content_type text not null, sha256 text not null, body text not null
);
${SAVED.map((table) => `create table ${table} (n bigint generated always as identity, id text primary key, body json not null);`).join("\n")}`,

  // The live API (PRD P3): the customers it knows, the events refused at the door in full, and when each code was asked for.
  `create table accounts (n bigint generated always as identity, id text primary key, body json not null);
alter table denials add column event json;
alter table waiting_codes add column asked_at timestamptz not null default now();`,

  // Speed (PRD P4): each question about the past has an index of just what it asks for, so a flood of other events neither slows it down nor hides the answer.
  `create index events_failed_browser_ts on events (user_agent, ts) where kind = 'login' and not success;
create index events_failed_ts on events (account_id, ts) where kind = 'login' and not success;
create index events_activity_ts on events (account_id, ts, seq) where city is not null and not refused and not (kind = 'login' and not success)
  and (body->>'status') is distinct from 'declined';
create index events_reset_ts on events (account_id, channel, ts) where kind = 'password_reset' and not refused;
create index events_device_used on events (account_id, device_id, ts) where not refused and not (kind = 'login' and not success);
create index events_small_charge_ts on events (account_id, ts) where type = 'card_charge' and amount_minor < 5000;
create index events_payment_ts on events (account_id, ts) where kind = 'transaction' and not refused;

create table device_accounts ( -- the accounts each device was on, and when it last was
  device_id text not null, account_id text not null, last_ts timestamptz not null,
  primary key (device_id, account_id)
);
insert into device_accounts select device_id, account_id, max(ts) from events where device_id is not null group by device_id, account_id;
create index device_accounts_ts on device_accounts (device_id, last_ts);

drop index signals_account_ts, signals_device_ts, signals_ip_ts, signals_payee_ts;
create index signals_account on signals (account_id, rule_id, score, ts);
create index signals_device on signals (device_id, rule_id, score, ts);
create index signals_ip on signals (ip, rule_id, score, ts);
create index signals_payee on signals (payee_id, rule_id, score, ts);`,

  // Meko in the background (PRD P4): the last signal it has confirmed.
  `create table sharing (upto bigint not null);
insert into sharing values (0);`,

  // The analysts' desk (PRD P5): who did what to a pattern or a stopped device, only ever added to, and an index for each thing the desk looks up.
  `create table review_log (
  n bigint generated always as identity primary key,
  at timestamptz not null default now(),
  account_id text not null, event_id text not null,
  body json not null
);
create index review_log_account on review_log (account_id, n);
create index review_log_event on review_log (event_id);
create index decisions_flagged on decisions (n) where action <> 'ALLOW';
create index denials_account on denials (account_id, n);
create index locked_devices_account on locked_devices ((body->>'accountId'));`,
];
