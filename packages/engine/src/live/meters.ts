import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { Reply } from "../runner/engine.js";

/** What waits, as the database has it now: cases for a person, one-time codes for an answer, and signals for Meko. */
export type Waiting = { cases: number; codes: number; unsent: number };

const WITHIN = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.8]; // seconds: the last is the deadline (P4)
type Labels = Record<string, string>;
type Sample = { name?: string; labels?: Labels; value: number };

/** One metric in Prometheus's text format. Every label's value is Tripwire's own (a route, a status, an answer), so none needs escaping. */
const metric = (name: string, type: "counter" | "gauge" | "histogram", help: string, samples: Sample[]) => [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`,
  ...samples.map((s) => `${s.name ?? name}${s.labels ? `{${Object.entries(s.labels).map(([k, v]) => `${k}="${v}"`).join(",")}}` : ""} ${s.value}`)];

/** Counts by their labels, since this process started. */
function counter() {
  const counts = new Map<string, number>();
  return {
    add: (labels: Labels) => void counts.set(JSON.stringify(labels), (counts.get(JSON.stringify(labels)) ?? 0) + 1),
    samples: (): Sample[] => [...counts].map(([labels, value]) => ({ labels: JSON.parse(labels) as Labels, value })),
  };
}

/** How long each route's requests took. Prometheus counts a request in every bucket it fits in. */
function timer(name: string) {
  const routes = new Map<string, { sum: number; count: number; within: number[] }>();
  return {
    add(route: string, seconds: number) {
      const t = routes.get(route) ?? { sum: 0, count: 0, within: WITHIN.map(() => 0) };
      routes.set(route, { sum: t.sum + seconds, count: t.count + 1, within: t.within.map((n, i) => n + Number(seconds <= WITHIN[i]!)) });
    },
    samples: () => [...routes].flatMap(([route, { sum, count, within }]): Sample[] => [
      ...within.map((value, i) => ({ name: `${name}_bucket`, labels: { route, le: String(WITHIN[i]) }, value })),
      { name: `${name}_bucket`, labels: { route, le: "+Inf" }, value: count }, { name: `${name}_sum`, labels: { route }, value: sum }, { name: `${name}_count`, labels: { route }, value: count }]),
  };
}

const whatWaits = ({ cases, codes, unsent }: Waiting, sharing: boolean) => [
  metric("tripwire_cases_waiting", "gauge", "Cases that wait for a person.", [{ value: cases }]),
  metric("tripwire_codes_waiting", "gauge", "One-time codes nobody has answered yet.", [{ value: codes }]),
  ...(sharing ? [metric("tripwire_signals_unsent", "gauge", "About how many signals Meko hasn't confirmed yet.", [{ value: unsent }])] : []),
];

/** What `GET /metrics` shows (PRD P6): the API's requests and answers since the start, and what waits now. Nothing in it is about a customer. */
export function openMeters(mode: string, sharing: boolean) {
  const requests = counter(), answers = counter(), seconds = timer("tripwire_request_seconds");
  return {
    /** Goes before every route it counts. */
    count: (async (c, next) => {
      const from = performance.now();
      await next();
      const route = `${c.req.method} ${routePath(c, -1)}`; // the route, since a path can hold a customer's ID
      requests.add({ route, status: String(c.res.status) });
      seconds.add(route, (performance.now() - from) / 1000);
    }) satisfies MiddlewareHandler,
    answered: ({ action, answer }: Reply) => answers.add({ action, answer }),
    /** Without `waiting`, the database didn't answer. */
    text: (waiting: Waiting | undefined) => [
      metric("tripwire_info", "gauge", "The mode Tripwire runs in.", [{ labels: { mode }, value: 1 }]),
      metric("tripwire_requests_total", "counter", "Requests to the live API.", requests.samples()),
      metric("tripwire_request_seconds", "histogram", "How long they took.", seconds.samples()),
      metric("tripwire_answers_total", "counter", "Answers to events, repeats included: what Tripwire decided (action), and what the app was told (answer).", answers.samples()),
      metric("tripwire_database_up", "gauge", "1 if the database just answered in time, else 0.", [{ value: waiting ? 1 : 0 }]),
      ...(waiting ? whatWaits(waiting, sharing) : []),
      metric("process_resident_memory_bytes", "gauge", "Memory in use.", [{ value: process.memoryUsage.rss() }]),
      metric("process_start_time_seconds", "gauge", "When this process started.", [{ value: Math.round(performance.timeOrigin / 1000) }]),
    ].flat().join("\n") + "\n",
  };
}
