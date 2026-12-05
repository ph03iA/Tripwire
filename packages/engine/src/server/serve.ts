/**
 * `npm run serve`: the dashboard's API on 127.0.0.1:8787 (engineering spec §2). It reads the run records in `runs/`;
 * only a person's review of a live learning run's draft connects to Meko, and the key never leaves this process.
 */
import { serve } from "@hono/node-server";
import { fileURLToPath } from "node:url";
import { mekoConfig } from "../config.js";
import { connectMcp } from "../meko/mcp.js";
import { logUsage } from "../runner/quota.js";
import { makeApp } from "./app.js";

const RUNS = fileURLToPath(new URL("../../../../runs/", import.meta.url));
const PORT = 8787; // the dashboard's Vite proxy points here

const app = makeApp({ runsDir: RUNS, connect: () => connectMcp(mekoConfig()), logUsage: (entry) => logUsage(entry) });
serve({ fetch: app.fetch, hostname: "127.0.0.1", port: PORT }, () => console.log(`Tripwire API on http://127.0.0.1:${PORT}, reading ${RUNS}`));
