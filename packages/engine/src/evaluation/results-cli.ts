// CLI: npm run results: the README's held-out results (PRD §8, DOC1), rendered from the run records in recorded/.
// Run it after a record is added to recorded/; a test fails while the README and the records disagree.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { heldOutRuns, readRecords, renderResults, withResults } from "./results.js";

const RECORDED = fileURLToPath(new URL("../../../../recorded/", import.meta.url));
const README = fileURLToPath(new URL("../../../../README.md", import.meta.url));

const records = readRecords(RECORDED);
writeFileSync(README, withResults(readFileSync(README, "utf8"), renderResults(records)));
const seeds = heldOutRuns(records);
console.log(`README results: ${seeds.length} held-out seeds with both runs${seeds.length ? ` (${seeds.map((s) => s.seed).join(", ")})` : ""}, from ${records.length} records in recorded/`);
