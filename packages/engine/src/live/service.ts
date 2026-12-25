import { CallerError, type Engine, type EngineParts, openEngine } from "../runner/engine.js";
import { openJournal } from "../runner/journal.js";
import { noTrace } from "../runner/trace.js";
import { storedSignals } from "../signals/stored.js";
import { oneAtATime } from "../store/db.js";
import { type EventStore, openStore } from "../store/store.js";

export type ServiceOptions = Pick<EngineParts, "profile" | "uaShare"> & {
  database: string; // a folder, or a postgres:// URL (store/db.ts)
  progress?: (line: string) => void;
};
export type Service = Pick<Engine, "handle" | "resolve" | "lost" | "journal"> & { close(): Promise<void> };

/** The engine as a service runs it: on its own, without Meko. Drafts are filed in the database, and code looks for an approved pattern. */
export const engineOn = (store: EventStore, { profile, uaShare, progress }: Omit<ServiceOptions, "database">): Promise<Engine> =>
  openEngine({ store, signals: storedSignals(store.db), trace: noTrace, profile, uaShare,
    learning: { file: openJournal(store.db).artifact, approve: async () => ({}), progress } });

/**
 * Tripwire as a service that outlives its process (PRD P2). Calls are handled one at a time, in the order they came, and
 * each is saved before it's answered: a process killed at any moment and started again carries on from the last one saved.
 * A caller that got no answer sends its call again, and one that was already handled gets the recorded answer.
 */
export async function openService({ database, ...known }: ServiceOptions): Promise<Service> {
  type Running = { engine: Engine; close(): Promise<void> };
  let running: Running | undefined = await start();
  let closed = false;
  const inTurn = oneAtATime();

  async function start(): Promise<Running> {
    const store = await openStore(database);
    try {
      return { engine: await engineOn(store, known), close: store.close };
    } catch (err) {
      await store.close();
      throw err;
    }
  }

  /** After a failure the engine may be out of step with its database, so the next call gets a new one, as after a restart. */
  const call = <T>(ask: (engine: Engine) => Promise<T>) => inTurn(async () => {
    if (closed) throw new Error("Tripwire is shutting down");
    const { engine, close } = (running ??= await start());
    try {
      return await ask(engine);
    } catch (err) {
      if (err instanceof CallerError) throw err;
      running = undefined;
      await close().catch(() => {});
      throw err;
    }
  });

  return {
    handle: (e) => call(async (engine) => (await engine.answerTo(e.id)) ?? engine.handle(e)),
    resolve: (eventId, passed) => call((engine) => engine.resolve(eventId, passed)),
    lost: (eventId, at) => call((engine) => engine.lost(eventId, at)),
    journal: () => call((engine) => engine.journal()),
    close: () => inTurn(async () => {
      closed = true;
      await running?.close();
    }),
  };
}
