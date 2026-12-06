import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeApp, type RunSummary } from "./app.js";

/**
 * The static demo's data (U7): the dashboard's API, over a folder of run records and with no Meko, answers every read the
 * pages make, and each answer is saved as the file a demo build reads in its place: `runs.json` and `runs/<id>.json`.
 */
export async function exportDemo(runsDir: string, outDir: string): Promise<RunSummary[]> {
  const app = makeApp({ runsDir, connect: () => Promise.reject(new Error("the static demo has no Meko")), logUsage: () => {} });
  const read = async (path: string) => {
    const res = await app.request(path);
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return res.text();
  };
  const list = await read("/api/runs");
  const runs = JSON.parse(list) as RunSummary[];
  rmSync(outDir, { recursive: true, force: true }); // an earlier export's runs never linger in the demo
  mkdirSync(join(outDir, "runs"), { recursive: true });
  writeFileSync(join(outDir, "runs.json"), list);
  for (const { runId } of runs) writeFileSync(join(outDir, "runs", `${runId}.json`), await read(`/api/runs/${encodeURIComponent(runId)}`));
  return runs;
}
