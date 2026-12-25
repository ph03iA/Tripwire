/**
 * `npm run live`: the live API (PRD P3) on 127.0.0.1:8788, for the payments app's own server to call (docs/live-api.md),
 * and the analysts' desk (P5) on 127.0.0.1:8789, once TRIPWIRE_ANALYSTS names someone (docs/desk.md). It runs on the
 * rules alone. With TRIPWIRE_MEKO=on, its signals also go to Meko, in the background.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { liveConfig } from "../config.js";
import { liveApp } from "./app.js";
import { deskApp } from "./desk-app.js";
import { openService } from "./service.js";
import { LIVE_DATAPACK, liveMeko, shareSignals } from "./share.js";

const PORT = 8788;
const DESK_PORT = 8789;
const PAGES = fileURLToPath(new URL("../../../dashboard/dist", import.meta.url));
const CODE_MINUTES = 30; // a one-time code nobody has answered by then no longer counts

const { keys, database, mode, meko, analysts } = liveConfig();
const service = await openService({ database, mode, progress: console.log });
const sharing = meko && shareSignals({ outbox: service, connect: liveMeko(meko), idKey: meko.idKey, log: console.error });
const server = serve({ fetch: liveApp({ service, mode, keys, log: console.error }).fetch, hostname: "127.0.0.1", port: PORT },
  () => console.log(`Tripwire's live API on http://127.0.0.1:${PORT}, in ${mode} mode${meko ? `, sharing its signals with Meko's ${LIVE_DATAPACK} datapack` : ""}`));
const built = existsSync(join(PAGES, "live.html"));
const desk = analysts.length > 0 && serve({ fetch: deskApp({ service, analysts, mode, log: console.error, ...(built && { pages: PAGES }) }).fetch, hostname: "127.0.0.1", port: DESK_PORT },
  () => console.log(built ? `The analysts' desk on http://127.0.0.1:${DESK_PORT}` : "The analysts' desk has no pages yet: run npm run build, and start again"));
const expiry = setInterval(() => service.expire(CODE_MINUTES).catch((err: Error) => console.error(`expiring codes failed: ${err.message}`)), 60_000);

/** The calls already here are answered, and then the database is closed. */
function stop() {
  clearInterval(expiry);
  void sharing?.stop();
  if (desk) desk.close();
  server.close(() => void service.close());
}
process.once("SIGINT", stop).once("SIGTERM", stop);
