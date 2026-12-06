import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { compress } from "hono/compress";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { generate } from "../generator/generate.js";
import type { Mcp } from "../meko/mcp.js";
import type { Metrics } from "../metrics.js";
import type { Case, ReviewVerdict } from "../runner/cases.js";
import { reviewDraft } from "../runner/promote.js";
import type { RunRecord, Stream } from "../runner/replay.js";

/** One run in the dashboard's run picker: what kind of run it was, and its headline numbers. */
export type RunSummary = Pick<RunRecord, "runId" | "seed" | "meko" | "agents" | "status" | "error" | "startedAt" | "finishedAt" | "events"> & {
  learning: boolean;
  decisions: number;
  signals: number;
  metrics?: Metrics;
};
/** A run with the stream it replayed: events, ground-truth labels and account profiles, rebuilt from its seed. */
export type RunDetail = { record: RunRecord; stream: Stream };
export type ReviewAnswer = { message: string; case: Case };

export type ServerDeps = {
  runsDir: string;
  connect: () => Promise<Mcp>; // Meko, for a person's review (L3): the only route that calls it
  logUsage: (entry: { ranAt: string; runId: string; mcp: Record<string, number> }) => void;
  now?: () => Date;
};

type Answer = { status: ContentfulStatusCode; body: ReviewAnswer | { error: string } };

const RUN_ID = /^[\w.-]+$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_REASON = 500;

/**
 * The dashboard's API (engineering spec §2): the run records in `runs/`, each with its stream, and a person's review of
 * a draft a live learning run left. Reading makes no Meko call.
 */
export function makeApp(deps: ServerDeps): Hono {
  const app = new Hono();
  const streams = new Map<number, Stream>();
  const streamOf = (seed: number) => streams.get(seed) ?? streams.set(seed, { seed, ...generate(seed) }).get(seed)!;
  let queue: Promise<unknown> = Promise.resolve(); // one review at a time, so two never overwrite each other's record

  app.use("*", loopbackOnly, compress());
  app.get("/api/runs", async (c) => c.json(await listRuns(deps.runsDir)));
  app.get("/api/runs/:id", async (c) => {
    const record = await readRun(deps.runsDir, c.req.param("id"));
    return record ? c.json({ record, stream: streamOf(record.seed) } satisfies RunDetail) : c.json({ error: "no such run" }, 404);
  });
  app.post("/api/runs/:id/cases/:account/review", sameOriginJson, async (c) => {
    const verdict = verdictOf(await c.req.json().catch(() => null), deps.now?.() ?? new Date());
    if (!verdict) return c.json({ error: `send {"approve": true or false, "reason": optional text up to ${MAX_REASON} characters}` }, 400);
    const run = queue.then(() => review(deps, c.req.param("id"), c.req.param("account"), verdict));
    queue = run.catch(() => undefined);
    const { status, body } = await run;
    return c.json(body, status);
  });
  return app;
}

/** The server binds to 127.0.0.1; a site that points its own name there still sends that name, so it's refused (DNS rebinding). */
const loopbackOnly: MiddlewareHandler = async (c, next) => {
  if (!LOOPBACK.has(new URL(c.req.url).hostname)) return c.json({ error: "this server answers only on localhost" }, 403);
  await next();
};

/** A review changes Meko, so only a local page may ask, in JSON, which a cross-site form can't send (CSRF). */
const sameOriginJson: MiddlewareHandler = async (c, next) => {
  const origin = c.req.header("origin");
  if (origin !== undefined && !LOOPBACK.has(hostnameOf(origin))) return c.json({ error: "a request from another site is refused" }, 403);
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "send JSON" }, 415);
  await next();
};

const hostnameOf = (url: string) => URL.parse(url)?.hostname ?? "";

function verdictOf(body: unknown, at: Date): ReviewVerdict | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { approve, reason } = body as Record<string, unknown>;
  if (typeof approve !== "boolean") return undefined;
  if (reason !== undefined && !(typeof reason === "string" && reason.length <= MAX_REASON)) return undefined;
  return { approve, at: at.toISOString(), by: "person (dashboard)", ...(reason ? { reason } : {}) };
}

/** A person's review (L3), as `npm run approve` makes it: the record is written back only when the review went through. */
async function review(deps: ServerDeps, id: string, accountId: string, verdict: ReviewVerdict): Promise<Answer> {
  const record = await readRun(deps.runsDir, id);
  if (!record) return { status: 404, body: { error: "no such run" } };
  if (!record.cases?.some((k) => k.accountId === accountId)) return { status: 404, body: { error: `the run has no case for ${accountId}` } };
  if (record.meko !== "on" || !record.learning) return { status: 409, body: { error: "only a live learning run's drafts can be reviewed in Meko" } };
  let mcp: Mcp;
  try {
    mcp = await deps.connect(); // a missing key throws before any promise exists: caught here too
  } catch (err) {
    return { status: 503, body: { error: (err as Error).message } }; // a config error names the variable, never its value
  }
  try {
    const message = await reviewDraft(record, accountId, verdict, mcp);
    await writeRecord(join(deps.runsDir, `${id}.json`), record);
    return { status: 200, body: { message, case: record.cases.find((k) => k.accountId === accountId)! } };
  } catch (err) {
    return { status: 502, body: { error: (err as Error).message } };
  } finally {
    if (mcp.calls.size) deps.logUsage({ ranAt: verdict.at, runId: record.runId, mcp: Object.fromEntries(mcp.calls) });
    await mcp.close();
  }
}

async function runFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isFile() && e.name.endsWith(".json")).map((e) => e.name);
}

/** A run's record, by ID; only a file listed in the runs folder, so an ID can't reach anything else. */
async function readRun(dir: string, id: string): Promise<RunRecord | undefined> {
  if (!RUN_ID.test(id) || !(await runFiles(dir)).includes(`${id}.json`)) return undefined;
  const record = await parsed(join(dir, `${id}.json`));
  return isRunRecord(record) ? record : undefined;
}

/** A file that isn't a run record, or one still being written, is left out. */
async function parsed(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

const isRunRecord = (x: unknown): x is RunRecord =>
  typeof x === "object" && x !== null && typeof (x as RunRecord).runId === "string" && Array.isArray((x as RunRecord).decisions);

async function listRuns(dir: string): Promise<RunSummary[]> {
  const runs: RunSummary[] = [];
  for (const file of await runFiles(dir)) {
    const record = await parsed(join(dir, file));
    if (isRunRecord(record)) runs.push(summary(record));
  }
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

const summary = (r: RunRecord): RunSummary => ({
  runId: r.runId, seed: r.seed, meko: r.meko, agents: r.agents, status: r.status, ...(r.error ? { error: r.error } : {}),
  startedAt: r.startedAt, finishedAt: r.finishedAt, events: r.events, learning: Boolean(r.learning),
  decisions: r.decisions.length, signals: r.signals.length, ...(r.metrics ? { metrics: r.metrics } : {}),
});

/** Same format as the replay CLI's; written beside it and renamed over it, so a crash never leaves half a record. */
async function writeRecord(file: string, record: RunRecord) {
  await writeFile(`${file}.tmp`, JSON.stringify(record, null, 1) + "\n");
  await rename(`${file}.tmp`, file);
}
