import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generate } from "../generator/generate.js";
import type { RunRecord } from "../runner/replay.js";
import type { RunDetail, RunSummary } from "./app.js";
import { exportDemo } from "./export.js";

test("U7: the static demo's files are the API's answers, the run list and each run with its seed's stream, and nothing else", async () => {
  const recorded = mkdtempSync(join(tmpdir(), "tripwire-recorded-"));
  const record: RunRecord = { runId: "42-off-a", seed: 42, meko: "off", agents: "rules", status: "ok", startedAt: "2026-12-05T10:00:00.000Z",
    finishedAt: "2026-12-05T10:00:01.000Z", events: 1999, findings: [], signals: [], decisions: [], denied: [], stepUps: [] };
  writeFileSync(join(recorded, `${record.runId}.json`), JSON.stringify(record, null, 1));
  writeFileSync(join(recorded, "notes.json"), "{\"not\": \"a run\"}");
  const out = join(mkdtempSync(join(tmpdir(), "tripwire-demo-")), "api");
  mkdirSync(join(out, "runs"), { recursive: true });
  writeFileSync(join(out, "runs", "42-old.json"), "{}"); // from an earlier export

  const listed = await exportDemo(recorded, out);

  assert.deepEqual(listed.map((r) => r.runId), ["42-off-a"]);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "runs.json"), "utf8")) as RunSummary[], listed);
  assert.deepEqual(readdirSync(join(out, "runs")), ["42-off-a.json"], "the earlier export's run is gone");
  const detail = JSON.parse(readFileSync(join(out, "runs", "42-off-a.json"), "utf8")) as RunDetail;
  assert.deepEqual(detail.record, record);
  const stream = generate(42);
  assert.equal(detail.stream.seed, 42);
  assert.deepEqual([detail.stream.events.length, detail.stream.labels.length], [stream.events.length, stream.labels.length]);
});
