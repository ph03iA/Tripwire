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

  // Speed (PRD P4): a pattern check finds the last hour's failed logins with one browser string without reading everyone's.
  `create index events_failed_browser_ts on events (user_agent, ts) where kind = 'login' and not success;`,

  // Meko in the background (PRD P4): the last signal it has confirmed.
  `create table sharing (upto bigint not null);
insert into sharing values (0);`,
];
