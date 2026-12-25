import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ReviewAnswer, RunDetail, RunSummary } from "./engine";
import { isHeldOut } from "./model/format";
import { parseRoute, type Route } from "./route";

/**
 * The static demo (U7): a build with `--mode demo` reads the API's answers from files beside the page, which
 * `npm run build:demo` saves there. There's no server behind it. tsx, which runs the tests, has no `import.meta.env`.
 */
export const DEMO = import.meta.env?.MODE === "demo";
const api = (path: string) => (DEMO ? `api/${path}.json` : `api/${path}`);
const details = new Map<string, Promise<RunDetail>>();

export const loadRuns = () => fetchJson<RunSummary[]>(api("runs"));

/** A run with its stream, fetched once per visit. */
export function loadRun(id: string): Promise<RunDetail> {
  const cached = details.get(id);
  if (cached) return cached;
  const loading = fetchJson<RunDetail>(api(`runs/${encodeURIComponent(id)}`));
  details.set(id, loading);
  loading.catch(() => details.delete(id)); // a failed load is tried again next time
  return loading;
}

/** After a review the server has written the record back: the next load reads it again. */
export const forgetRun = (id: string) => details.delete(id);

/** A person's review of a draft (L3): the server promotes or files it in Meko, and answers with the case as it is now. */
export const reviewCase = (runId: string, accountId: string, verdict: { approve: boolean; reason?: string }) =>
  fetchJson<ReviewAnswer>(`api/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(accountId)}/review`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(verdict),
  });

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(`${body.error ?? res.statusText} (${res.status})`);
}

export type Loaded<T> = { data?: T; error?: Error; reload: () => void };

/** The load for one key, and only for that key: a stale answer never shows under a new one. A reload keeps the old answer until the new one is in, and next to its error if it fails. */
export function useLoad<T>(key: string | undefined, load: (key: string) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key?: string; data?: T; error?: Error }>({});
  const [round, setRound] = useState(0); // a reload asks again for the same key
  useEffect(() => {
    if (key === undefined) return;
    let live = true;
    load(key).then((data) => live && setState({ key, data }), (error: Error) => live && setState((was) => ({ ...(was.key === key && was), key, error })));
    return () => {
      live = false;
    };
  }, [key, load, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return { ...(state.key === key ? state : {}), reload };
}

const onHashChange = (cb: () => void) => {
  addEventListener("hashchange", cb);
  return () => removeEventListener("hashchange", cb);
};

export const useHash = () => useSyncExternalStore(onHashChange, () => location.hash);
export const useRoute = (): Route => parseRoute(useHash());

/** The run a bare link opens: the newest finished learning run, else the newest finished one, else the newest. A held-out stream's run comes last. */
export function defaultRun(runs: RunSummary[]): RunSummary | undefined {
  const ok = runs.filter((r) => r.status === "ok");
  const tuned = ok.filter((r) => !isHeldOut(r));
  return tuned.find((r) => r.learning) ?? tuned[0] ?? ok[0] ?? runs[0];
}
