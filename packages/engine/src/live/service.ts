import { CallerError, type Engine, openEngine, type Reply } from "../runner/engine.js";
import { openJournal } from "../runner/journal.js";
import type { Mode } from "../runner/modes.js";
import { noTrace } from "../runner/trace.js";
import { storedSignals } from "../signals/stored.js";
import { oneAtATime, transaction } from "../store/db.js";
import { type EventStore, openStore } from "../store/store.js";
import type { AccountProfile, TripwireEvent } from "../types.js";
import { openAccounts } from "./accounts.js";
import { type Desk, openDesk } from "./desk.js";
import type { Waiting } from "./meters.js";
import { openOutbox, type Outbox } from "./share.js";

/** `database` is a folder, or a postgres:// URL (store/db.ts). */
export type ServiceOptions = { mode: Mode; database: string };
export type Service = Pick<Engine, "resolve" | "lost" | "act" | "expire" | "journal"> & Outbox & {
  /** A customer the app has, or what changed about one. Their events are refused until the service knows them. */
  account(profile: AccountProfile): Promise<void>;
  /** One event's answer, and why. The same event again gets what's on record. */
  handle(e: TripwireEvent): Promise<Reply>;
  /** What an analyst looks at (P5). It takes its turn like an event, so it always sees whole calls. */
  read<T>(ask: (desk: Desk) => Promise<T>): Promise<T>;
  /** What waits for someone (P6). It also shows that the database answers, and in time. */
  waiting(): Promise<Waiting>;
  close(): Promise<void>;
};

/** Nothing within the deadline. The call may still have been saved, and counts once when it's sent again. */
export class LateError extends Error {}
const ANSWER_MS = 800; // PRD P4
/**
 * A call that waits longer than this for its turn is dropped: it would only be answered too late, and make the next ones
 * late too. Measured with 1.6 times the calls it can take: 75% answered in time, against 65% without the margin.
 */
const TURN_MS = 600;

/** Signals are numbered as they're written, so the last one's number says about how many Meko still misses, without counting them. */
const WAITING = `select (select count(*)::int from cases where body->>'status' = 'draft') as cases, (select count(*)::int from waiting_codes) as codes,
  (select coalesce(max(n), 0) from signals)::float8 - (select upto from sharing)::float8 as unsent`;

/** The engine as a service runs it: on its own, without Meko. Drafts are filed in the database, and code looks for an approved pattern. */
export async function liveEngine(store: EventStore, { mode }: Pick<ServiceOptions, "mode">): Promise<Omit<Service, "close">> {
  const { put, ...known } = await openAccounts(store.db);
  const engine = await openEngine({ mode, store, signals: storedSignals(store.db), trace: noTrace, ...known,
    learning: { file: openJournal(store.db).artifact, approve: async () => ({}) } });
  const desk = openDesk(store.db);
  return {
    ...engine,
    ...openOutbox(store.db),
    read: (ask) => ask(desk),
    waiting: async () => (await store.db.query<Waiting>(WAITING))[0]!,
    account: (profile) => transaction(store.db, () => put(profile)),
    async handle(e) {
      if (!known.profile(e.accountId)) throw new CallerError(`${e.accountId} isn't an account on record: send it first`);
      const before = await engine.answerTo(e);
      if (before) return before;
      await engine.handle(e);
      return (await engine.answerTo(e))!;
    },
  };
}

/**
 * Tripwire as a service that outlives its process (PRD P2). Calls are handled one at a time, in the order they came, and
 * each is saved before it's answered: a process killed at any moment and started again carries on from the last one saved.
 * A caller that got no answer sends its call again, and one that was already handled gets the recorded answer. Every
 * caller hears something within the deadline, whatever the database or the calls before it are doing (P4).
 */
export async function openService({ database, ...options }: ServiceOptions): Promise<Service> {
  type Running = Awaited<ReturnType<typeof liveEngine>> & { close(): Promise<void> };
  let running: Running | undefined = await start();
  let closed = false;
  const inTurn = oneAtATime();

  async function start(): Promise<Running> {
    const store = await openStore(database);
    try {
      return { ...(await liveEngine(store, options)), close: store.close };
    } catch (err) {
      await store.close();
      throw err;
    }
  }

  /** After a failure the engine may be out of step with its database, so the next call gets a new one, as after a restart. */
  const call = <T>(ask: (engine: Running) => Promise<T>, turnBy = Infinity) => inTurn(async () => {
    if (closed) throw new Error("Tripwire is shutting down");
    if (performance.now() > turnBy) throw new LateError(`its turn didn't come within ${TURN_MS} ms`);
    const engine = (running ??= await start());
    try {
      return await ask(engine);
    } catch (err) {
      if (err instanceof CallerError) throw err;
      running = undefined;
      await engine.close().catch(() => {});
      throw err;
    }
  });

  /** What the app waits for. A call that's late goes on to its end, so the next ones find its work done. */
  function inTime<T>(ask: (engine: Running) => Promise<T>): Promise<T> {
    const { promise: late, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => reject(new LateError(`no answer within ${ANSWER_MS} ms`)), ANSWER_MS);
    return Promise.race([call(ask, performance.now() + TURN_MS), late]).finally(() => clearTimeout(timer));
  }

  return {
    account: (profile) => inTime((engine) => engine.account(profile)),
    handle: (e) => inTime((engine) => engine.handle(e)),
    resolve: (eventId, passed) => inTime((engine) => engine.resolve(eventId, passed)),
    lost: (eventId, at) => inTime((engine) => engine.lost(eventId, at)),
    act: (a) => call((engine) => engine.act(a)),
    read: (ask) => call((engine) => engine.read(ask)),
    waiting: () => inTime((engine) => engine.waiting()),
    expire: (minutes) => call((engine) => engine.expire(minutes)),
    journal: () => call((engine) => engine.journal()),
    unshared: (now) => call((engine) => engine.unshared(now)),
    shared: (n) => call((engine) => engine.shared(n)),
    close: () => inTurn(async () => {
      closed = true;
      await running?.close();
    }),
  };
}
