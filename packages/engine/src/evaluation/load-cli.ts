/**
 * `npm run load -- --url http://127.0.0.1:8788`: a seed's stream, sent to a running live API at a steady rate (PRD P6).
 * Each event goes out on time, whatever became of the ones before it, as a payments app's would. Codes and losses are
 * answered from the labels. Its made-up customers stay in that database, so it's for one that's only for testing.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { liveConfig } from "../config.js";
import { generate } from "../generator/generate.js";
import type { Answer, Reply } from "../runner/engine.js";
import { worldAround } from "../runner/replay.js";

const P95_MS = 300; // PRD P4
const { values } = parseArgs({ options: { url: { type: "string" }, seed: { type: "string", default: "42" }, rate: { type: "string", default: "20" } } });
const rate = Number(values.rate); // events a second
if (!values.url || !(rate > 0)) {
  console.error("usage: npm run load -- --url http://127.0.0.1:8788 [--seed 42] [--rate 20]\nIt leaves made-up customers in that Tripwire's database, so use one that's only for testing.");
  process.exit(2);
}
const [key] = liveConfig().keys;

const run = `load-${Date.now().toString(36)}-`; // before every ID, so a second run isn't taken for the first one sent again
const renamed = JSON.stringify(generate(Number(values.seed))).replace(/"(?=(acc|evt|dev|pay|bnk|mer)_)/g, `"${run}`);
const { events, labels, accounts } = JSON.parse(renamed) as ReturnType<typeof generate>;
const label = new Map(labels.map((l) => [l.eventId, l]));

const took: number[] = [];
const count = (counts: Record<string, number>, what: string) => (counts[what] = (counts[what] ?? 0) + 1);
const [decided, answers, failures]: Record<string, number>[] = [{}, {}, {}];

async function call(method: string, path: string, body: unknown): Promise<unknown> {
  const from = performance.now();
  const res = await fetch(new URL(path, values.url), { method, headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  const reply = await res.json() as { error?: string };
  took.push(performance.now() - from);
  if (!res.ok) throw new Error(`${res.status} ${reply.error}`);
  return reply;
}
const outcome = (eventId: string, what: string) => call("POST", "/v1/outcomes", { eventId, outcome: what }) as Promise<{ answer: Answer }>;
const world = worldAround({
  async handle(e) {
    const { action, answer } = await call("POST", "/v1/events", e) as Reply;
    count(decided!, action);
    count(answers!, answer);
    return answer;
  },
  resolve: async (id, passed) => (await outcome(id, passed ? "code_passed" : "code_failed")).answer,
  lost: async (id) => void (await outcome(id, "lost")),
}, (id) => label.get(id)!);

for (const { id, ...profile } of accounts) await call("PUT", `/v1/accounts/${id}`, profile);
took.length = 0; // from here on it's what the app waits for
const start = performance.now();
const playing: Promise<unknown>[] = [];
for (const [i, e] of events.entries()) {
  await sleep(Math.max(0, start + (1000 * i) / rate - performance.now()));
  playing.push(world.play(e).catch((err: Error) => count(failures!, err.message)));
}
await Promise.all(playing);
await world.reportLosses(Infinity);
const seconds = (performance.now() - start) / 1000;

took.sort((a, b) => a - b);
const within = (share: number) => took[Math.min(took.length - 1, Math.floor(share * took.length))]!;
const listed = (counts: Record<string, number>) => Object.entries(counts).map(([what, n]) => `${what} ${n}`).join(", ");
console.log(`${events.length} events in ${seconds.toFixed(0)} s, ${(events.length / seconds).toFixed(1)} a second; ${took.length} calls with the codes and losses`);
console.log(`decided: ${listed(decided!)}; told the app: ${listed(answers!)}`);
console.log(`answered within ${within(0.5).toFixed(1)} ms (half of them), ${within(0.95).toFixed(1)} ms (95 in 100), ${within(0.99).toFixed(1)} ms (99 in 100), ${within(1).toFixed(1)} ms (all)`);

const problems = [
  ...Object.entries(failures!).map(([why, n]) => `${n} failed: ${why}`),
  ...(within(0.95) < P95_MS ? [] : [`too slow: 95 in 100 have to be answered within ${P95_MS} ms`]),
  ...(decided!.STEP_UP || decided!.BLOCK ? [] : ["it stopped nothing, in a stream with attacks in it"]),
];
for (const problem of problems) console.error(problem);
process.exitCode = problems.length ? 1 : 0;
