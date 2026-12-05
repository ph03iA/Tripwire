import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Append-only logs of what every ON run and spike check sent, retries included. K8 matched these to the portal's Usage page exactly. */
export const QUOTA_LOG = fileURLToPath(new URL("../../../../runs/quota.jsonl", import.meta.url));
export const SPIKE_LOG = fileURLToPath(new URL("../../../../runs/spike/attempts.jsonl", import.meta.url));

/** The three monthly counters Meko caps that a run can use up (K8). conversation_create and memory_get_all aren't counted. */
export type Usage = { conversationMessages: number; memorySearches: number; kbSearches: number };
/** The Standard tier's caps on the portal's Usage page, 2026-12-05 (Meko's free upgrade for ContextCon). Memory adds (30,000) and datapacks (50) are far from theirs. */
export const LIMITS: Usage = { conversationMessages: 10_000, memorySearches: 5_000, kbSearches: 5_000 };
// shortcut: Meko doesn't say when its month resets, and it wasn't the 1st or the upgrade (K8), so the guard counts the
// last 31 days: they hold any month's usage so far, and over-count after a reset. Use the reset day once Meko gives it.
export const WINDOW_DAYS = 31;
/** PRD §9: what one ON run may spend. */
export const CEILING = { conversationMessages: 120, searches: 800 };
/** The dry run's search is ideal, while a live one repeats a search that misses a fresh signal (A7), so the estimate gets headroom. */
export const HEADROOM = 1.25;

const COUNTED: Record<string, keyof Usage> = {
  conversation_add_message: "conversationMessages",
  memory_search: "memorySearches",
  knowledgebase_search: "kbSearches",
};

export function usageOf(calls: Record<string, number>): Usage {
  const usage: Usage = { conversationMessages: 0, memorySearches: 0, kbSearches: 0 };
  for (const [tool, n] of Object.entries(calls)) if (COUNTED[tool]) usage[COUNTED[tool]] += n;
  return usage;
}

/** What the logs' lines from the last WINDOW_DAYS add up to. Lines are `{ ranAt, mcp: { tool: attempts } }`, written by the runner and the spike. */
export function usedLately(now = Date.now(), files = [QUOTA_LOG, SPIKE_LOG]): Usage {
  const since = now - WINDOW_DAYS * 24 * 60 * 60_000;
  const total = usageOf({});
  for (const file of files.filter(existsSync)) {
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      const entry = JSON.parse(line) as { ranAt?: string; mcp?: Record<string, number> };
      if (!entry.ranAt || Date.parse(entry.ranAt) < since) continue;
      const used = usageOf(entry.mcp ?? {});
      for (const k of Object.keys(total) as (keyof Usage)[]) total[k] += used[k];
    }
  }
  return total;
}

/** Why a run needing `needed` doesn't fit what's left of the monthly quota, one sentence per counter; empty when it fits (PRD R7). */
export function overQuota(used: Usage, needed: Usage, limits = LIMITS): string[] {
  return (Object.keys(limits) as (keyof Usage)[]).flatMap((k) =>
    used[k] + needed[k] > limits[k] ? [`${k}: ${used[k]} used in the last ${WINDOW_DAYS} days + ${needed[k]} needed > ${limits[k]}`] : []);
}

/** Why one run that needs `u` breaks PRD §9's per-run ceiling, one sentence per limit; empty when it fits. */
export function overCeiling(u: Usage): string[] {
  const searches = u.memorySearches + u.kbSearches;
  return [
    ...(u.conversationMessages > CEILING.conversationMessages
      ? [`conversation messages: ${u.conversationMessages} needed > ${CEILING.conversationMessages} per run`] : []),
    ...(searches > CEILING.searches ? [`searches: ${searches} needed > ${CEILING.searches} per run`] : []),
  ];
}

/** Everything that stops a live ON run before it connects: PRD §9's per-run ceiling, then the monthly quota (R7). */
export const preflight = (needed: Usage, used: Usage) => [...overCeiling(needed), ...overQuota(used, needed)];

export const withHeadroom = (u: Usage): Usage => ({
  conversationMessages: Math.ceil(u.conversationMessages * HEADROOM),
  memorySearches: Math.ceil(u.memorySearches * HEADROOM),
  kbSearches: Math.ceil(u.kbSearches * HEADROOM),
});

export function logUsage(entry: { ranAt: string; runId: string; mcp: Record<string, number> }, file = QUOTA_LOG) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(entry) + "\n");
}
