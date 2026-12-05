import { useEffect, useState, useSyncExternalStore } from "react";
import type { RunDetail, RunSummary } from "./engine";
import { parseRoute, type Route } from "./route";

// shortcut: the pages read the local API (npm run serve); the static demo (U7, M6) will read the same JSON from files.
const details = new Map<string, Promise<RunDetail>>();

export const loadRuns = () => getJson<RunSummary[]>("api/runs");

/** A run with its stream, fetched once per visit. */
export function loadRun(id: string): Promise<RunDetail> {
  const cached = details.get(id);
  if (cached) return cached;
  const loading = getJson<RunDetail>(`api/runs/${encodeURIComponent(id)}`);
  details.set(id, loading);
  loading.catch(() => details.delete(id)); // a failed load is tried again next time
  return loading;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(`${path}: ${res.status} ${body.error ?? res.statusText}`);
}

/** The load for one key, and only for that key: a stale answer never shows under a new one. */
export function useLoad<T>(key: string | undefined, load: (key: string) => Promise<T>): { data?: T; error?: Error } {
  const [state, setState] = useState<{ key?: string; data?: T; error?: Error }>({});
  useEffect(() => {
    if (key === undefined) return;
    let live = true;
    load(key).then((data) => live && setState({ key, data }), (error: Error) => live && setState({ key, error }));
    return () => {
      live = false;
    };
  }, [key, load]);
  return state.key === key ? state : {};
}

const onHashChange = (cb: () => void) => {
  addEventListener("hashchange", cb);
  return () => removeEventListener("hashchange", cb);
};

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(onHashChange, () => location.hash));
}

/** The run a bare link opens: the newest finished learning run, else the newest finished one, else the newest. */
export function defaultRun(runs: RunSummary[]): RunSummary | undefined {
  const ok = runs.filter((r) => r.status === "ok");
  return ok.find((r) => r.learning) ?? ok[0] ?? runs[0];
}
