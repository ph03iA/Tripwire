import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { lockFile } from "./lock.js";
import { MIGRATIONS } from "./schema.js";

/** One connection to Postgres, for one caller at a time: whatever runs between a transaction's start and its end is part of it. */
export type Db = {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Statements without parameters, several at once if need be. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
};

/**
 * The database, brought up to date (PRD P2): a Postgres server by its URL, or PGlite (Postgres in this process), kept in
 * a folder or, for a single run, in memory. Only one Tripwire uses a database at a time, since each keeps part of the
 * state in memory too. `versions` are the migrations of its tables: the engine's own, unless it's a database for something else.
 * shortcut: PGlite never forces its writes to disk, so a folder survives a killed process but maybe not a power cut; use a server for real data.
 */
export async function openDb(where?: string, versions = MIGRATIONS): Promise<Db> {
  const url = where && /^postgres(ql)?:\/\//.test(where) ? where : undefined;
  const db = await (url ? server(url) : embedded(where));
  try {
    await migrate(db, versions); // however long that takes
    return url ? watched(db) : db;
  } catch (err) {
    await db.close();
    throw err;
  }
}

/** Runs what it's given one at a time, in the order it came. */
export function oneAtATime(): <T>(run: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (run) => {
    const mine = last.then(run);
    last = mine.catch(() => {});
    return mine;
  };
}

/** All of it or none of it: an error undoes everything since the start, and is thrown on. */
export async function transaction<T>(db: Db, run: () => Promise<T>): Promise<T> {
  await db.exec("begin");
  try {
    const result = await run();
    await db.exec("commit");
    return result;
  } catch (err) {
    await db.exec("rollback").catch(() => {}); // the connection may be what failed, and then the server undoes it
    throw err;
  }
}

/** Brings a database up to this version, and refuses one a newer Tripwire has already changed. */
async function migrate(db: Db, versions: string[]): Promise<void> {
  await db.exec("create table if not exists migrations (id integer primary key, applied_at timestamptz not null default now())");
  const [at] = await db.query<{ version: number }>("select coalesce(max(id), 0) as version from migrations");
  if (at!.version > versions.length) {
    throw new Error(`the database is at version ${at!.version}, and this Tripwire only knows ${versions.length}: run the newer one`);
  }
  for (const [i, sql] of versions.entries()) {
    if (i < at!.version) continue;
    await transaction(db, async () => {
      await db.exec(sql);
      await db.query("insert into migrations (id) values ($1)", [i + 1]);
    });
  }
}

async function embedded(folder: string | undefined): Promise<Db> {
  // shortcut: V8 in Node 24 now and then crashes while it frees PGlite's compiled code (nodejs/node#66366), so it keeps that code; drop this once 24.x has the fix.
  setFlagsFromString("--no-wasm-code-gc");
  if (folder) mkdirSync(folder, { recursive: true });
  const release = folder ? lockFile(`${folder}.lock`, "tripwire", (h) => `another Tripwire (pid ${h.pid}, since ${h.since}) is using the database in ${folder}`) : () => {};
  try {
    const db = await PGlite.create(folder ? { dataDir: folder } : {});
    return {
      query: async <T>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params)).rows,
      exec: async (sql) => void (await db.exec(sql)),
      close: () => db.close().finally(release),
    };
  } catch (err) {
    release();
    throw err;
  }
}

const STUCK_MS = 10_000; // no statement of a running Tripwire takes this long

/**
 * A server can stop answering while its connection stays open, and whoever asked it something would wait for good. So
 * after a while the connection is closed: everything asked on it fails, and its caller opens a new one.
 */
function watched({ query, exec, close }: Db): Db {
  const inTime = async <T>(asked: Promise<T>) => {
    const stuck = setTimeout(close, STUCK_MS);
    return asked.finally(() => clearTimeout(stuck));
  };
  return { query: (sql, params) => inTime(query(sql, params)), exec: (sql) => inTime(exec(sql)), close };
}

const ONE_WRITER = 8_675_309; // the advisory lock's key: any number, the same in every version

/** Connections this process has closed, by name. When the network fails, the server may not hear of it for a minute, and the lock is still theirs. */
const closed = new Set<string>();

async function server(connectionString: string): Promise<Db> {
  const name = `tripwire ${randomUUID()}`;
  const client = new pg.Client({ connectionString, application_name: name, connectionTimeoutMillis: 5_000 });
  client.on("error", () => {}); // a connection lost between calls: the next query fails, and its caller opens a new one
  await client.connect();
  const inTurn = oneAtATime(); // an agent's rules ask their questions side by side: PGlite queues them itself, and pg 9 won't
  const db: Db = {
    query: async <T>(sql: string, params?: unknown[]) => (await inTurn(() => client.query(sql, params))).rows as T[],
    exec: async (sql) => void (await inTurn(() => client.query(sql))),
    close() {
      closed.add(name);
      return Promise.race([client.end(), sleep(2_000, undefined, { ref: false })]); // a server that's gone never says goodbye
    },
  };
  // The server drops a vanished client within a minute, and its lock with it, instead of after hours.
  await db.exec("set tcp_keepalives_idle = 30; set tcp_keepalives_interval = 10; set tcp_keepalives_count = 3");
  if (closed.size) await db.query("select pg_terminate_backend(pid, 2000) from pg_stat_activity where application_name = any($1)", [[...closed]]);
  const [lock] = await db.query<{ mine: boolean }>("select pg_try_advisory_lock($1) as mine", [ONE_WRITER]);
  if (lock!.mine) {
    closed.clear();
    return db;
  }
  await db.close();
  throw new Error("another Tripwire is using this database");
}

/**
 * A map the engine reads from memory and Postgres keeps, in the order its entries were first set. `save` writes what
 * changed since the last one, inside the call's transaction. A value changed in place has to be set again.
 */
export class SavedMap<V> extends Map<string, V> {
  readonly #changed = new Set<string>();
  readonly #table: string;

  private constructor(table: string) {
    super();
    this.#table = table;
  }

  static async load<V>(db: Db, table: string): Promise<SavedMap<V>> {
    const map = new SavedMap<V>(table);
    for (const { id, body } of await db.query<{ id: string; body: V }>(`select id, body from ${table} order by n`)) map.set(id, body);
    map.#changed.clear();
    return map;
  }

  override set(id: string, value: V): this {
    this.#changed.add(id);
    return super.set(id, value);
  }

  override delete(id: string): boolean {
    this.#changed.add(id);
    return super.delete(id);
  }

  async save(db: Db): Promise<void> {
    for (const id of this.#changed) {
      if (this.has(id)) await db.query(`insert into ${this.#table} (id, body) values ($1, $2) on conflict (id) do update set body = excluded.body`, [id, JSON.stringify(this.get(id))]);
      else await db.query(`delete from ${this.#table} where id = $1`, [id]);
    }
    this.#changed.clear();
  }
}
