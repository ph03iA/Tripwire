// CLI: npm run rule-record -- [--meko dry|on] [run files]: what each rule did over the live runs (PRD R9): the codes it asked
// real customers for, and the stops it was behind. It files the held-out live runs in recorded/, and any live run named,
// unless they're there already, and then asks:
//   dry  (the default) a Postgres in this process, gone afterwards. No account, no network
//   on   the signals datapack's own (MEKO_DATABASE_URL), which also has every live run filed there when it ended
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { mekoDatabase } from "../config.js";
import type { RunRecord } from "../runner/replay.js";
import { heldOutRuns, readRecords } from "./results.js";
import { ask, file, render, withRecord } from "./rule-record.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { meko: { type: "string", default: "dry" } } });
if (values.meko !== "dry" && values.meko !== "on") {
  console.error(`--meko must be dry or on, not ${values.meko}`);
  process.exit(2);
}
const named = positionals.map((f) => JSON.parse(readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), f), "utf8")) as RunRecord); // npm runs this from packages/engine
const notLive = named.findIndex((r) => r.meko !== "on" || r.status !== "ok");
if (notLive >= 0) {
  console.error(`${positionals[notLive]} isn't the record of a live run that finished`);
  process.exit(2);
}
const heldOut = heldOutRuns(readRecords(fileURLToPath(new URL("../../../../recorded/", import.meta.url)))).map((s) => s.on);
console.log(await withRecord(values.meko === "on" ? mekoDatabase() : undefined, async (db) => {
  for (const r of [...heldOut, ...named]) await file(db, r);
  return render(await ask(db));
}));
