import { setTimeout as sleep } from "node:timers/promises";
import type { Mcp } from "../meko/mcp.js";
import { sendOrFind, UnknownOutcomeError, type Wait } from "../meko/retry.js";
import { receiptId } from "../signals/meko.js";
import { type Approval, reviewCase, type ReviewVerdict } from "./cases.js";
import type { RunRecord } from "./replay.js";
import { ANALYST, openConversation, putArtifact, sessionId } from "./trace.js";

const PROMOTE_AFTER_MS = [0, 5000, 20_000]; // K4's waits: a memory without its embedding yet comes back in not_found_ids
type Row = { id: string; conversation_id?: string };

/**
 * L4, K4's flow: the pattern gets its own approval conversation in the patterns datapack, with no turns, so Meko mines
 * nothing from it (K6); then a memory_add linked to it, memory_promote, and its ID found in the promoted list, with at
 * most three promotions. The conversation's ID comes from the run and the account, so approving again finds it: a
 * pattern already promoted there is left as it is, and one added but not promoted is promoted rather than added twice.
 */
export async function approvePattern(mcp: Mcp, o: { datapackId: string; runId: string; accountId: string; text: string; wait?: Wait }): Promise<Required<Approval>> {
  const { datapackId, runId, accountId, wait = sleep } = o;
  const approvalConversation = await openConversation(mcp, datapackId, sessionId(runId, `approval:${accountId}`), `approval of case ${accountId}, run ${runId}`,
    ANALYST);
  const where = { datapack_id: datapackId, conversation_id: approvalConversation };
  const memoryIn = async (promoted: boolean) => (await listed(mcp, where, promoted)).find((r) => sameId(r.conversation_id, approvalConversation))?.id;
  const done = await memoryIn(true);
  if (done) return { memoryId: done, approvalConversation };
  const send = async () => receiptId(await mcp.call("memory_add", { ...where, agent_id: ANALYST, text: o.text }, "write-once"));
  const memoryId = (await memoryIn(false)) ?? (await sendOrFind(send, () => memoryIn(false), `memory_add for the pattern of case ${accountId}`, wait));
  for (const ms of PROMOTE_AFTER_MS) {
    await wait(ms);
    await mcp.call("memory_promote", { ...where, agent_id: ANALYST, memory_ids: [memoryId] }, "write-once").catch(unlessUnknown);
    if ((await memoryIn(true)) === memoryId) return { memoryId, approvalConversation };
  }
  throw new Error(`L4: the pattern of case ${accountId} (memory ${memoryId}) isn't in the promoted list after ${PROMOTE_AFTER_MS.length} promotions`);
}

/**
 * A person's review of a draft a live learning run left (L3), as `npm run approve` makes it: approving promotes the
 * pattern into the run's patterns datapack, and either way a new version of the draft is filed under its case. It
 * changes the record, and says what happened; a case already reviewed is left as it is.
 */
export async function reviewDraft(record: RunRecord, accountId: string, verdict: ReviewVerdict, mcp: Mcp, wait?: Wait): Promise<string> {
  const { k, conversationId, datapack, datapackId } = caseIn(record, accountId);
  if (k.status !== "draft") return `case ${accountId} was already ${k.status}, by ${k.review?.by}, so nothing changed`;
  await reviewCase(k, verdict, {
    approve: (acc, text) => approvePattern(mcp, { datapackId, runId: record.runId, accountId: acc, text, wait }),
    file: (_acc, filename, contentType, text) => putArtifact(mcp, { datapackId, conversationId, filename, contentType, text }),
  });
  const promoted = k.review?.memoryId ? `: pattern ${k.review.memoryId} promoted in ${datapack}` : "";
  return `case ${accountId} ${k.status}${promoted}`;
}

/** The account's case in a live learning run's record, with the case conversation and the patterns datapack its review goes to. */
function caseIn(record: RunRecord, accountId: string) {
  const k = record.cases?.find((c) => c.accountId === accountId);
  if (!k) throw new Error(`the record has no case for ${accountId}`);
  const conversationId = record.conversations?.cases[accountId];
  if (record.meko !== "on" || !record.learning || !conversationId) throw new Error("only a live learning run's drafts can be reviewed in Meko");
  return { k, conversationId, ...record.learning };
}

/** A promotion's outcome is read from the promoted list, so one whose answer was lost only means the list decides. */
const unlessUnknown = (err: unknown) => {
  if (!(err instanceof UnknownOutcomeError)) throw err;
};

/** Meko lists conversation IDs with dashes (K4) and takes them without. */
const sameId = (a: string | undefined, b: string) => a?.replaceAll("-", "") === b.replaceAll("-", "");

/** The datapack's private or promoted memories: memory_get_all lists them all whatever conversation it's given, and isn't a search. */
async function listed(mcp: Mcp, where: Record<string, string>, promoted: boolean): Promise<Row[]> {
  const key = promoted ? "promoted_memories" : "memories";
  const rows: Row[] = [];
  for (let page = 1; ; page++) {
    const out = await mcp.call("memory_get_all", { ...where, ...(promoted && { promoted: true }), page, page_size: 100 }, "read") as Record<string, unknown> | null;
    const list = out?.[key];
    if (!Array.isArray(list) || typeof out?.total_pages !== "number") throw new Error(`memory_get_all: no ${key} page in the answer`);
    rows.push(...(list as Row[]));
    if (page >= out.total_pages) return rows;
  }
}
