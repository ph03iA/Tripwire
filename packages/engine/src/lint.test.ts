import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const AGENT_FILE = `${ROOT}packages/engine/src/agents/probe.ts`; // never written: ESLint lints the text as if it were there
const ANALYST_FILE = `${ROOT}packages/engine/src/learning/probe.ts`;
const ENGINE_FILE = `${ROOT}packages/engine/src/runner/probe.ts`;
const SERVICE_FILE = `${ROOT}packages/engine/src/live/probe.ts`;

async function restrictedImports(source: string, filePath = AGENT_FILE, what = "x"): Promise<number> {
  const [result] = await new ESLint({ cwd: ROOT }).lintText(`import ${what} from "${source}";\nexport default x;\n`, { filePath });
  return result!.messages.filter((m) => m.ruleId === "no-restricted-imports").length;
}

test("agents can't import ground truth: the generator, runner, metrics, labels file or data folder (PRD R3)", async () => {
  for (const source of ["../generator/generate.js", "../runner/replay.js", "../metrics.js", "../../../../data/labels.json", "../../../../data/events.jsonl"]) {
    assert.equal(await restrictedImports(source), 1, source);
    assert.equal(await restrictedImports(source, ANALYST_FILE), 1, `the analyst: ${source}`);
  }
  assert.equal(await restrictedImports("../store/store.js"), 0, "the store is allowed");
});

test("the engine and the live service can't import ground truth either: only the replay around it plays the world from the labels (PRD R3)", async () => {
  for (const source of ["../generator/generate.js", "../runner/replay.js", "../metrics.js", "../../../../data/labels.json"]) {
    for (const file of [ENGINE_FILE, SERVICE_FILE]) assert.equal(await restrictedImports(source, file), 1, `${source} in ${file}`);
  }
  assert.equal(await restrictedImports("./cases.js", ENGINE_FILE), 0, "its own modules are allowed");
  assert.equal(await restrictedImports("../runner/engine.js", SERVICE_FILE), 0, "the service runs the engine");
  for (const file of [ENGINE_FILE, SERVICE_FILE, AGENT_FILE]) {
    assert.equal(await restrictedImports("../types.js", file, "type { Label as x }"), 1, `the label type: ${file}`);
    assert.equal(await restrictedImports("../types.js", file, "type { TripwireEvent as x }"), 0);
  }
  assert.equal(await restrictedImports("../types.js", ENGINE_FILE.replace("probe", "replay"), "type { Label as x }"), 0, "the replay reads them");
});
