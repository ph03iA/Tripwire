/**
 * `npm run live`: the live API (PRD P3) on port 8788, for the payments app's own server to call (docs/live-api.md), and
 * the analysts' desk (P5) on port 8789, once TRIPWIRE_ANALYSTS names someone (docs/desk.md). Both listen on this computer
 * only, unless TRIPWIRE_HOST says otherwise. It runs on the rules alone. With TRIPWIRE_MEKO=on, its signals also go to
 * Meko, in the background. How to run it for real is in docs/running.md (P6).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { ConfigError, liveConfig } from "../config.js";
import { liveApp } from "./app.js";
import { closed } from "./closing.js";
import { deskApp } from "./desk-app.js";
import { jsonLog } from "./log.js";
import { openService } from "./service.js";
import { LIVE_DATAPACK, liveMeko, shareSignals } from "./share.js";

const PORT = 8788;
const DESK_PORT = 8789;
const PAGES = fileURLToPath(new URL("../../../dashboard/dist", import.meta.url));
const CODE_MINUTES = 30; // a one-time code nobody has answered by then no longer counts

const log = jsonLog();
/** A failed start, or a bug. Only its message and stack are logged: an error's other fields can hold a setting, such as the database's password. */
process.on("uncaughtException", (err: Error) => {
  log.error(err instanceof ConfigError ? err.message : (err.stack ?? String(err)));
  process.exit(1);
});

const { keys, database, mode, meko, analysts, host } = liveConfig();
const service = await openService({ database, mode });
const sharing = meko && shareSignals({ outbox: service, connect: liveMeko(meko), idKey: meko.idKey, log });
const server = serve({ fetch: liveApp({ service, mode, keys, sharing: meko !== undefined, log }).fetch, hostname: host, port: PORT },
  () => log.info(`Tripwire's live API on http://${host}:${PORT}, in ${mode} mode${meko ? `, sharing its signals with Meko's ${LIVE_DATAPACK} datapack` : ""}`));
const built = existsSync(join(PAGES, "live.html"));
const desk = analysts.length > 0 && serve({ fetch: deskApp({ service, analysts, mode, log, ...(built && { pages: PAGES }) }).fetch, hostname: host, port: DESK_PORT },
  () => log.info(built ? `The analysts' desk on http://${host}:${DESK_PORT}` : "The analysts' desk has no pages yet: run npm run build, and start again"));
const expiry = setInterval(() => service.expire(CODE_MINUTES).catch((err: Error) => log.error(`expiring codes failed: ${err.message}`)), 60_000);

/** The calls already here are answered, and then the database is closed. With nothing left to wait for, the process ends. */
async function stop() {
  log.info("stopping");
  clearInterval(expiry);
  await Promise.all([closed(server), desk && closed(desk), sharing?.stop()]);
  await service.close();
  log.info("stopped");
}
process.once("SIGINT", stop).once("SIGTERM", stop);
