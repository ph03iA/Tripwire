import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { MekoConfig } from "../config.js";
import { connectMcp, type Mcp } from "../meko/mcp.js";
import { findDatapack, restClient } from "../meko/rest.js";
import type { Wait } from "../meko/retry.js";
import { openConversation, sessionId } from "../runner/trace.js";
import { asMemory } from "../signals/meko.js";
import type { Db } from "../store/db.js";
import type { RiskSignal } from "../types.js";
import type { Log } from "./log.js";

export const LIVE_DATAPACK = "tripwire-live"; // apart from the replays', which empty theirs before each run

/** The signals Meko hasn't confirmed yet, by the number each got when it was written. A restart carries on where the last one stopped. */
export type Outbox = {
  /** The first one to send, or, without a `signal`, how far they're all too old: past 72 hours they no longer count in any decision (C2). */
  unshared(now: Date): Promise<{ n: number; signal: RiskSignal | null } | undefined>;
  /** Everything up to `n` is dealt with. */
  shared(n: number): Promise<void>;
};

/** It looks 1,000 ahead at most: after weeks without Meko, passing over the old ones in one go would hold up every answer. */
const NEXT = `select n::float8 as n, case when counts then body end as signal from (
  select n, body, ts >= $1::timestamptz - interval '72 hours' as counts from signals where n > (select upto from sharing) order by n limit 1000
) ahead order by counts desc, case when counts then ahead.n else -ahead.n end limit 1`;

export const openOutbox = (db: Db): Outbox => ({
  unshared: async (now) => (await db.query<{ n: number; signal: RiskSignal | null }>(NEXT, [now.toISOString()]))[0],
  shared: async (n) => void (await db.query("update sharing set upto = $1", [n])),
});

const KIND: Record<string, string> = { deviceId: "dev", ip: "ip", payeeId: "pay", merchantId: "mer" };

/** The signal as Meko gets it: every ID as a keyed hash, so equal ones still link, and none of the words about it. */
export function anonymous(s: RiskSignal, idKey: string): RiskSignal {
  const hash = (kind: string, id: string) => `${kind}_${createHmac("sha256", idKey).update(`${kind}:${id}`).digest("hex").slice(0, 16)}`;
  const entities = Object.fromEntries(Object.entries(s.entities).map(([field, id]) => [field, hash(KIND[field]!, id)]));
  return { ...s, accountId: hash("acc", s.accountId), eventId: hash("evt", s.eventId), entities, evidence: "details stay with the app" };
}

type Meko = { mcp: Mcp; datapackId: string };
export type Sharing = {
  outbox: Outbox;
  connect(wait: Wait): Promise<Meko>;
  idKey: string;
  log: Log;
  now?: () => Date;
  wait?: (ms: number, until: AbortSignal) => Promise<void>;
};

const POLL_MS = 2_000;
const LONGEST_WAIT_MS = 60_000;

/**
 * Sends Meko every shared signal, oldest first, while decisions go on from the database's own copy: none ever waits for
 * this (PRD P4). After a failure it waits, connects again and sends the same signal once more, so Meko may hold one
 * twice, under the same key, but misses none that still counts.
 * shortcut: one at a time, about 1 to 2 a second; send several at once if a plan ever allows more adds than that.
 */
export function shareSignals({ outbox, connect, idKey, log, now = () => new Date(), wait = (ms, signal) => sleep(ms, undefined, { signal }) }: Sharing) {
  const stopping = new AbortController();
  const pause: Wait = (ms) => wait(ms, stopping.signal);
  let meko: Meko | undefined;
  let failures = 0; // since a signal last got through

  async function open(): Promise<Meko> {
    meko = await connect(pause);
    stopping.signal.throwIfAborted();
    await openConversation(meko.mcp, meko.datapackId, conversationIn(meko), "signals from the live service", "tripwire:runner");
    return meko;
  }

  async function send(s: RiskSignal) {
    const { mcp, datapackId } = meko ?? (await open());
    await mcp.call("memory_add", { datapack_id: datapackId, conversation_id: conversationIn({ datapackId }), ...asMemory(anonymous(s, idKey)) }, "write-once");
    if (failures) log.info("signals reach Meko again");
    failures = 0;
  }

  /** The next signal, or a rest when there's none. */
  async function step() {
    const next = await outbox.unshared(now());
    if (!next) return pause(POLL_MS);
    if (next.signal) await send(next.signal);
    await outbox.shared(next.n);
  }

  async function hangUp() {
    const { mcp } = meko ?? {};
    meko = undefined;
    await mcp?.close().catch(() => {});
  }

  async function failed(err: Error) {
    if (stopping.signal.aborted) return;
    if (failures === 0) log.error(`sharing signals with Meko failed, and is tried again until it works: ${err.message}`);
    await hangUp();
    await pause(Math.min(1_000 * 2 ** failures++, LONGEST_WAIT_MS)).catch(() => {});
  }

  async function run() {
    while (!stopping.signal.aborted) await step().catch(failed);
    await hangUp();
  }

  const running = run();
  return {
    /** What isn't sent yet goes out after the next start. */
    async stop() {
      stopping.abort();
      await hangUp(); // a call that's under way fails now, instead of holding up the exit
      await running;
    },
  };
}

/** One for all the service's signals. Its ID is known beforehand, so opening it twice finds the same one (K10). */
const conversationIn = ({ datapackId }: Pick<Meko, "datapackId">) => sessionId(datapackId, "live-signals");

export const liveMeko = (cfg: MekoConfig): Sharing["connect"] => async (wait) =>
  ({ datapackId: await findDatapack(restClient(cfg, { wait }), LIVE_DATAPACK), mcp: await connectMcp(cfg, wait) });
