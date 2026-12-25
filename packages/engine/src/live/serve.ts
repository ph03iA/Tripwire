/**
 * `npm run live`: the live API (PRD P3) on 127.0.0.1:8788, for the payments app's own server to call (docs/live-api.md).
 * It runs on the rules alone. With TRIPWIRE_MEKO=on, its signals also go to Meko, in the background.
 */
import { serve } from "@hono/node-server";
import { liveConfig } from "../config.js";
import { liveApp } from "./app.js";
import { openService } from "./service.js";
import { LIVE_DATAPACK, liveMeko, shareSignals } from "./share.js";

const PORT = 8788;
const CODE_MINUTES = 30; // a one-time code nobody has answered by then no longer counts

const { keys, database, mode, meko } = liveConfig();
const service = await openService({ database, mode, progress: console.log });
const sharing = meko && shareSignals({ outbox: service, connect: liveMeko(meko), idKey: meko.idKey, log: console.error });
const server = serve({ fetch: liveApp({ service, mode, keys, log: console.error }).fetch, hostname: "127.0.0.1", port: PORT },
  () => console.log(`Tripwire's live API on http://127.0.0.1:${PORT}, in ${mode} mode${meko ? `, sharing its signals with Meko's ${LIVE_DATAPACK} datapack` : ""}`));
const expiry = setInterval(() => service.expire(CODE_MINUTES).catch((err: Error) => console.error(`expiring codes failed: ${err.message}`)), 60_000);

/** The calls already here are answered, and then the database is closed. */
function stop() {
  clearInterval(expiry);
  void sharing?.stop();
  server.close(() => void service.close());
}
process.once("SIGINT", stop).once("SIGTERM", stop);
