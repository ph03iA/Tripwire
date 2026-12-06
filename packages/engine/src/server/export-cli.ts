// CLI: npm run export-demo, the second half of npm run build:demo: the run records in recorded/ as the static demo's
// data, in the dashboard's build (U7). Reads files only: no Meko, no keys.
import { fileURLToPath } from "node:url";
import { exportDemo } from "./export.js";

const RECORDED = fileURLToPath(new URL("../../../../recorded/", import.meta.url));
const OUT = fileURLToPath(new URL("../../../dashboard/dist/api/", import.meta.url));

const runs = await exportDemo(RECORDED, OUT);
if (runs.length === 0) {
  console.error(`no run records in ${RECORDED}, so the demo would be empty`);
  process.exit(1);
}
console.log(`static demo: ${runs.length} recorded runs → ${OUT}`);
