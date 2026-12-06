/**
 * `npm run approve -- <run record> <account> [--reject] [--reason <text>]`: a person reviews a draft that a live learning
 * run left for one (PRD L3). Approving promotes its pattern in the run's patterns datapack (L4); rejecting only marks it.
 * Either way a new version of the draft is filed, and the record is updated. The HTTP endpoint comes with M4's server.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { mekoConfig } from "../config.js";
import { connectMcp } from "../meko/mcp.js";
import { reviewDraft } from "./promote.js";
import { logUsage } from "./quota.js";
import type { RunRecord } from "./replay.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { reject: { type: "boolean", default: false }, reason: { type: "string" } } });
const [recordFile, accountId] = positionals;
if (!recordFile || !accountId) {
  console.error("usage: npm run approve -- <run record> <account> [--reject] [--reason <text>]");
  process.exit(2);
}
const path = resolve(process.env.INIT_CWD ?? process.cwd(), recordFile); // npm runs this from packages/engine
const record = JSON.parse(readFileSync(path, "utf8")) as RunRecord;
const mcp = await connectMcp(mekoConfig());
const ranAt = new Date().toISOString();
try {
  const verdict = { approve: !values.reject, at: ranAt, by: "person (npm run approve)", ...(values.reason && { reason: values.reason }) };
  console.log(await reviewDraft(record, accountId, verdict, mcp));
  writeFileSync(path, JSON.stringify(record, null, 1) + "\n");
} finally {
  if (mcp.calls.size) logUsage({ ranAt, runId: record.runId, mcp: Object.fromEntries(mcp.calls) }); // a case already reviewed sends nothing
  await mcp.close();
}
