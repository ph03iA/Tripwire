import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

/**
 * How a call may be retried (engineering spec §6):
 * - `read`: searches, gets, lists, status
 * - `idempotent`: writes that are safe to repeat (artifact_put by content hash, datapack create, conversation writes
 *   with a `seed` or `session_id`)
 * - `write-once`: writes that could duplicate if resent (memory_add, promotion). They retry only when Meko refused
 *   them (429); after anything short of a clear refusal the outcome is unknown, and the caller looks before it sends again.
 */
export type Op = "read" | "idempotent" | "write-once";

/** An HTTP failure from an API we call (Meko, Groq or Gemini), with the wait it asked for. */
export class HttpError extends Error {
  override name = "HttpError";
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
  }
}

export class MekoError extends HttpError {
  override name = "MekoError";
}

/** The write may or may not have been applied: look for it before sending it again. */
export class UnknownOutcomeError extends MekoError {
  override name = "UnknownOutcomeError";
  constructor(what: string, cause: unknown) {
    super(`${what}: outcome unknown (${cause instanceof Error ? cause.message : String(cause)})`);
  }
}

export type Failure = "rate-limited" | "transient" | "permanent";
export type Wait = (ms: number) => Promise<void>;

const FIND_AFTER_MS = [0, 2000, 3000]; // about 5 s (spec §6)

/**
 * A memory_add whose answer was lost is looked for with `find`, for about 5 s, and sent again only when it isn't there,
 * 3 times in all (spec §6). The lost one may still arrive later, so a caller trusts only the ID this returns.
 */
export async function sendOrFind(send: () => Promise<string>, find: () => Promise<string | undefined>, what: string, wait: Wait): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof UnknownOutcomeError)) throw err;
      const id = await foundSoon(find, wait);
      if (id) return id;
      if (tries >= ATTEMPTS) throw new Error(`${what}: sent ${ATTEMPTS} times, and it isn't in Meko (${err.message})`, { cause: err });
    }
  }
}

async function foundSoon(find: () => Promise<string | undefined>, wait: Wait): Promise<string | undefined> {
  for (const ms of FIND_AFTER_MS) {
    await wait(ms);
    const id = await find();
    if (id) return id;
  }
  return undefined;
}

const ATTEMPTS = 3;
const MAX_WAIT_MS = 60_000;
// InternalError is the server failing while it handled the call, the JSON-RPC version of a 5xx.
const TRANSIENT_MCP = new Set<number>([ErrorCode.RequestTimeout, ErrorCode.ConnectionClosed, ErrorCode.InternalError]);
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `attempt`, retrying per the operation's policy with exponential backoff and Retry-After. */
export async function withRetry<T>(what: string, op: Op, attempt: () => Promise<T>, wait: Wait = sleep): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (err) {
      const failure = classify(err);
      if (failure === "transient" && op === "write-once") throw new UnknownOutcomeError(what, err);
      if (failure === "permanent" || tries >= ATTEMPTS || asksTooLong(err)) throw err;
      await wait(delayMs(tries, err));
    }
  }
}

/** Meko asked for a longer wait than the client gives a call: surface the error rather than retry early. */
const asksTooLong = (err: unknown) => err instanceof HttpError && (err.retryAfterMs ?? 0) > MAX_WAIT_MS;

/**
 * `permanent` only when Meko clearly refused: a 4xx other than 429, a JSON-RPC error other than an internal one, or a
 * tool that answered with an error. Anything else (a 5xx, an internal error, a timeout, a dropped connection, a
 * success that can't be read) may have been applied.
 */
export function classify(err: unknown): Failure {
  const status = statusOf(err);
  if (status === 429) return "rate-limited";
  if (status !== undefined) return status >= 400 && status < 500 ? "permanent" : "transient";
  if (err instanceof McpError) return TRANSIENT_MCP.has(err.code) ? "transient" : "permanent";
  return err instanceof MekoError ? "permanent" : "transient"; // a MekoError without a status is the tool's own answer
}

/** The HTTP status behind an error, if any: the SDK's StreamableHTTPError calls it `code` (-1 for an unreadable answer). */
const statusOf = (err: unknown) => (err instanceof HttpError ? err.status : err instanceof StreamableHTTPError ? err.code : undefined);

/** The wait a response asks for in its Retry-After header, given in seconds or as an HTTP date (RFC 9110), if any. */
export function retryAfterMs(res: Response, now = Date.now()): number | undefined {
  const value = res.headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return ms > 0 ? ms : undefined;
}

/** Retry-After when Meko sent one (a minute at most, see asksTooLong), else 0.5 s, 1 s, 2 s… with jitter. */
function delayMs(tries: number, err: unknown): number {
  if (err instanceof HttpError && err.retryAfterMs) return err.retryAfterMs;
  return Math.min(500 * 2 ** (tries - 1), 4000) + Math.floor(Math.random() * 250);
}
