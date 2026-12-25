import { useEffect } from "react";
import { useLoad, type Loaded } from "../data";
import type { Slice } from "../engine";
import { sentence } from "../model/format";
import { indexRun, LIVE, type RunIndex } from "../model/run";

/** The desk said no, and why. */
export class DeskError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const SILENT = "Tripwire isn't answering: is npm run live still running?";
/** The desk's API (PRD P5), on the server this page came from. The session is in a cookie that no script here can read. */
export async function ask<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(path, { method, ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }).catch(() => {
    throw new DeskError(SILENT, 0);
  });
  const answer = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new DeskError(answer.error ? `${sentence(answer.error)}.` : SILENT, res.status);
  return answer;
}

const REFRESH_MS = 15_000;

/** What a page shows, read again every so often while someone's looking. When the session ends, so does the page. */
export function useDesk<T>(path: string, onSignedOut: () => void): Loaded<T> {
  const loaded = useLoad<T>(path, ask);
  const { error, reload } = loaded;
  useEffect(() => {
    const timer = setInterval(() => document.hidden || reload(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);
  useEffect(() => {
    if (error instanceof DeskError && error.status === 401) onSignedOut();
  }, [error, onSignedOut]);
  return loaded;
}

/** What the desk sends, as the pages read a run: one that learns without Meko, and about whose customers nobody knows the ground truth. */
export function asRun({ events, accounts, matches, waiting, ...journal }: Slice): RunIndex {
  const record = { ...journal, runId: LIVE, seed: 0, meko: "off", agents: "rules", status: "ok", startedAt: "", finishedAt: "", events: events.length } as const;
  return { ...indexRun({ record, stream: { seed: 0, events, accounts, labels: [] } }), matched: new Map(Object.entries(matches)), waiting: new Set(waiting) };
}
