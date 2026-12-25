import assert from "node:assert/strict";
import { test } from "node:test";
import { dryMeko } from "../meko/dry.js";
import type { Mcp } from "../meko/mcp.js";
import { MekoError, UnknownOutcomeError } from "../meko/retry.js";
import type { Case } from "./cases.js";
import { approvePattern, reviewDraft } from "./promote.js";
import type { RunRecord } from "./replay.js";
import { sessionId } from "./trace.js";

const noWait = async () => {};
const pattern = { datapackId: "dp", runId: "run-1", accountId: "acc_1", text: "[pattern] Approved attack pattern from case acc_1", wait: noWait };
const approval = sessionId("run-1", "approval:acc_1");

/** The dry stand-in, with some tools answering differently. */
function withTools(overrides: Record<string, (args: Record<string, unknown>, dry: ReturnType<typeof dryMeko>) => Promise<unknown>>) {
  const dry = dryMeko();
  const mcp: Mcp = { ...dry, call: async (tool, args, op) => (overrides[tool] ? overrides[tool](args, dry) : dry.call(tool, args, op)) };
  return { dry, mcp };
}

test("L4: approving adds the pattern linked to its own approval conversation, promotes it, and finds it in the promoted list", async () => {
  const dry = dryMeko();
  const approved = await approvePattern(dry, pattern);
  assert.deepEqual(approved, { memoryId: [...dry.promoted.keys()][0], approvalConversation: approval });
  assert.deepEqual(dry.conversations.get(approval)?.messages, [], "no turns, so Meko mines nothing from it (K6)");
  assert.equal(dry.promoted.get(approved.memoryId)?.data, pattern.text);
  assert.equal(dry.promoted.get(approved.memoryId)?.conversation_id, approval);
  assert.equal(dry.memories.size, 0, "a promoted memory leaves the private store (K4)");

  assert.deepEqual(await approvePattern(dry, pattern), approved, "approving again does nothing");
  assert.deepEqual([dry.calls.get("memory_add"), dry.calls.get("memory_promote"), dry.promoted.size], [1, 1, 1]);
});

test("L4: a pattern added but not promoted is promoted on the next approval, not added twice", async () => {
  const refused = withTools({ memory_promote: async () => { throw new MekoError("memory_promote: forbidden", 403); } });
  await assert.rejects(approvePattern(refused.mcp, pattern), /forbidden/);
  assert.equal(refused.dry.memories.size, 1);
  const approved = await approvePattern(refused.dry, pattern);
  assert.deepEqual([refused.dry.calls.get("memory_add"), refused.dry.promoted.has(approved.memoryId), refused.dry.memories.size], [1, true, 0]);
});

test("L4: a memory_add whose answer was lost is found in its conversation, not sent twice; a missing one is sent again, and after 3 the approval stops", async () => {
  let adds = 0;
  const lost = withTools({ memory_add: async (args, dry) => {
    adds++;
    await dry.call("memory_add", args, "write-once"); // Meko stored it, but the answer never arrived
    throw new UnknownOutcomeError("memory_add", new Error("socket hang up"));
  } });
  const approved = await approvePattern(lost.mcp, pattern);
  assert.deepEqual([adds, lost.dry.promoted.has(approved.memoryId)], [1, true]);

  const missing = withTools({ memory_add: async (args, dry) => {
    if (++adds === 2) throw new UnknownOutcomeError("memory_add", new Error("socket hang up"));
    return dry.call("memory_add", args, "write-once");
  } });
  const again = await approvePattern(missing.mcp, pattern);
  assert.deepEqual([adds, [...missing.dry.promoted.keys()]], [3, [again.memoryId]]);

  const never = withTools({ memory_add: async () => { throw new UnknownOutcomeError("memory_add", new Error("socket hang up")); } });
  await assert.rejects(approvePattern(never.mcp, pattern), /sent 3 times, and it isn't in Meko/);
  assert.equal(never.dry.calls.get("memory_promote"), undefined);
});

test("L4: a promotion whose answer was lost is read from the promoted list; one that never shows there stops after three tries", async () => {
  const lost = withTools({ memory_promote: async (args, dry) => {
    await dry.call("memory_promote", args, "write-once");
    throw new UnknownOutcomeError("memory_promote", new Error("socket hang up"));
  } });
  assert.ok(lost.dry.promoted.has((await approvePattern(lost.mcp, pattern)).memoryId));

  const waits: number[] = [];
  const unindexed = withTools({ memory_promote: async (args) => ({ inserted_ids: [], updated_ids: [], not_found_ids: args.memory_ids }) });
  await assert.rejects(approvePattern(unindexed.mcp, { ...pattern, wait: async (ms) => void waits.push(ms) }), /isn't in the promoted list after 3 promotions/);
  assert.deepEqual(waits, [0, 5000, 20_000]);
});

const CASE = "c".repeat(32);
const draftCase = (): Case => ({ accountId: "acc_1", closedBy: "l1", closedAt: "2026-11-05T10:01:00.000Z", reason: "stopped",
  indicators: { newDevice: true, payees: [], sequence: ["login"] }, keys: ["newDevice"], title: "Case acc_1: newDevice", wouldHaveMatched: [],
  draftedBy: "template", status: "draft", versions: { draft: ["h1"], report: ["h2"] } });
const record = (meko: RunRecord["meko"]) => ({ runId: "run-1", meko, learning: { datapack: "tripwire-patterns-x", datapackId: "dp" },
  conversations: { run: "", ledger: "", cases: { acc_1: CASE } }, cases: [draftCase()] }) as unknown as RunRecord;

test("npm run approve: a person approves a live learning run's draft once; other records and accounts are refused", async () => {
  const dry = dryMeko();
  const verdict = { approve: true, at: "2026-12-05T12:00:00.000Z", by: "person (npm run approve)" };
  await assert.rejects(reviewDraft(record("dry"), "acc_1", verdict, dry, noWait), /only a live learning run's drafts/);
  await assert.rejects(reviewDraft(record("on"), "acc_9", verdict, dry, noWait), /no case for acc_9/);
  assert.equal(dry.calls.size, 0);

  const r = record("on");
  const memoryId = () => [...dry.promoted.keys()][0];
  assert.equal(await reviewDraft(r, "acc_1", verdict, dry, noWait), `case acc_1 approved: pattern ${memoryId()} promoted in tripwire-patterns-x`);
  const k = r.cases![0]!;
  assert.deepEqual([k.status, k.review?.by, k.review?.memoryId, k.versions.draft.length], ["approved", verdict.by, memoryId(), 2]);
  assert.match(dry.promoted.get(memoryId()!)!.data, /^\[pattern\] Approved attack pattern from case acc_1/);
  const calls = JSON.stringify([...dry.calls]);
  assert.equal(await reviewDraft(r, "acc_1", { ...verdict, approve: false }, dry, noWait), "case acc_1 was already approved, by person (npm run approve), so nothing changed");
  assert.equal(JSON.stringify([...dry.calls]), calls, "no Meko call");
});
