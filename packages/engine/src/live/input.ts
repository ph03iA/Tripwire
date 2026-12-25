import { isIP } from "node:net";
import type { Context } from "hono";
import type { Act } from "../runner/engine.js";
import type { AccountProfile, TripwireEvent } from "../types.js";

/** What a caller sent isn't what the API takes. The message names the fields, never what was in them. */
export class InputError extends Error {}

/** The problems with a value, each naming where it is. */
type Check = (x: unknown, at: string) => string[];

const is = (must: string, ok: (x: unknown) => boolean): Check => (x, at) => (ok(x) ? [] : [`${at} must be ${must}`]);
const text = (must: string, form: RegExp) => is(must, (x) => typeof x === "string" && form.test(x));
const oneOf = (...values: string[]) => is(values.length > 1 ? `one of ${values.join(", ")}` : values[0]!, (x) => values.includes(x as string));
const flag = is("true or false", (x) => typeof x === "boolean");
const between = (least: number, most: number) => is(`a number from ${least} to ${most}`, (x) => typeof x === "number" && x >= least && x <= most);
const optional = (check: Check): Check => (x, at) => (x === undefined ? [] : check(x, at));
const listOf = (most: number, check: Check): Check => (x, at) =>
  Array.isArray(x) && x.length <= most ? x.flatMap((item, i) => check(item, `${at}[${i}]`)) : [`${at} must be a list of at most ${most}`];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
/** An object with these fields and no others, so a misspelt optional field is an error and not a silent gap. */
const object = (fields: Record<string, Check>): Check => (x, at) => {
  if (!isObject(x)) return [`${at || "the body"} must be an object`];
  const unknown = Object.keys(x).filter((field) => !Object.hasOwn(fields, field)).length;
  return [...Object.entries(fields).flatMap(([field, check]) => check(x[field], at ? `${at}.${field}` : field)),
    ...(unknown ? [`${at || "the body"} has ${unknown} field(s) Tripwire doesn't know`] : [])];
};

/** IDs are only ever IDs, so no free text gets in through one, and none can be mistaken for two (a space or a slash joins them inside Tripwire). */
const id = text("an ID: 1 to 64 letters, digits, _ . : or -, starting with a letter or digit", /^[A-Za-z0-9][\w.:-]{0,63}$/);
const eventId: Check = (x, at) => [...id(x, at), ...(String(x).endsWith("-otp") ? [`${at} can't end in -otp, which names a code's answer`] : [])];
const phone = text("a phone number: an optional + and 6 to 15 digits", /^\+?\d{6,15}$/);
const userAgent = text("1 to 512 printable characters", /^[^\p{C}\p{Zl}\p{Zp}]{1,512}$/u);
/** This century: Postgres has no year 0, and an event it can't store would fail each time it's sent again. */
const time = is("an ISO 8601 time with its time zone, from the year 2000 on, like 2026-11-03T05:00:00Z", (x) =>
  typeof x === "string" && /^20\d\d-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/.test(x) && !Number.isNaN(Date.parse(x)));
const place = { country: text("a two-letter country code", /^[A-Z]{2}$/), city: text("a city's name", /^[\p{L}\p{M}][\p{L}\p{M} .'’()-]{0,79}$/u) };
const geo: Check = (x, at) => {
  const problems = object({ ...place, lat: optional(between(-90, 90)), lon: optional(between(-180, 180)) })(x, at);
  return problems.length || ("lat" in (x as object)) === ("lon" in (x as object)) ? problems : [`${at} must have both lat and lon, or neither`];
};

const base = { id: eventId, ts: time, accountId: id };
const client = { ip: is("an IP address", (x) => typeof x === "string" && isIP(x) > 0), geo, deviceId: id, userAgent };

/** What each kind of event has to carry. The API never takes a `step_up_result`: a code's answer is an outcome. */
const EVENTS: Record<string, Check> = {
  login: object({ ...base, ...client, kind: oneOf("login"), success: flag, method: oneOf("password", "otp"), failureReason: optional(oneOf("bad_password", "locked")) }),
  password_reset: object({ ...base, ...client, kind: oneOf("password_reset"), channel: oneOf("email", "sms", "support") }),
  account_change: object({ ...base, ...client, kind: oneOf("account_change"), field: oneOf("email", "phone", "password", "payout_method", "2fa_off"),
    channel: oneOf("web", "app", "support") }),
  support_contact: object({ ...base, kind: oneOf("support_contact"), channel: oneOf("phone", "chat"), intent: oneOf("reset_password", "change_email", "other"),
    callerPhone: phone, callerGeo: geo, verification: object({ method: oneOf("kba", "otp", "none"), passed: flag }) }),
  transaction: object({ ...base, ...client, kind: oneOf("transaction"), type: oneOf("card_charge", "transfer", "payout"),
    amountMinor: is("a whole number of paise, up to 1000000000000", (x) => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= 1e12),
    currency: oneOf("INR"), merchantId: optional(id), merchantCategory: optional(id), payeeId: optional(id), payeeIsNew: optional(flag),
    status: oneOf("approved", "declined") }),
};
const ACCOUNT = object({ registeredPhone: phone, home: object(place), knownDevices: listOf(100, object({ id, userAgent })), knownPayees: listOf(1000, id), bankPayee: id });
const OUTCOME = object({ eventId, outcome: oneOf("code_passed", "code_failed", "lost") });

function checked<T>(check: Check, body: unknown, at = ""): T {
  const problems = check(body, at);
  if (problems.length) throw new InputError(problems.slice(0, 10).join("; "));
  return body as T;
}

const aKind: Check = (x) => oneOf(...Object.keys(EVENTS))((x as { kind?: unknown } | null)?.kind, "kind");
/** Clocks differ by a little. An event from further ahead would make every later one look old. */
const AHEAD_MS = 5 * 60_000;

/** An event, with its time in UTC as Tripwire writes it. */
export function eventFrom(body: unknown, now: Date): TripwireEvent {
  const { kind } = checked<TripwireEvent>(aKind, body);
  const e = checked<TripwireEvent>(EVENTS[kind]!, body);
  const at = new Date(e.ts);
  if (at.getTime() > now.getTime() + AHEAD_MS) throw new InputError("ts is in the future");
  return { ...e, ts: at.toISOString() };
}

/** What happened to an event after its answer. */
export type OutcomeReport = { eventId: string; outcome: "code_passed" | "code_failed" | "lost" };
export const outcomeFrom = (body: unknown) => checked<OutcomeReport>(OUTCOME, body);

export const idFrom = (given: string, what: string) => checked<string>(id, given, what);
export const accountFrom = (accountId: string, body: unknown): AccountProfile => ({ ...checked<AccountProfile>(ACCOUNT, body), id: idFrom(accountId, "the account") });

const short = is("text of at most 200 characters", (x) => typeof x === "string" && x.length <= 200);
const SIGN_IN = object({ name: short, password: short });
export const signInFrom = (body: unknown) => checked<{ name: string; password: string }>(SIGN_IN, body);

/** What a reviewer asks for (P5). Every act needs a reason, since the log keeps it. */
const reason = text("1 to 500 printable characters, and not only spaces", /^(?=.*\S)[^\p{C}\p{Zl}\p{Zp}]{1,500}$/u);
const ACTS: Record<Act["do"], Check> = {
  approve: object({ do: oneOf("approve"), accountId: id, reason }),
  reject: object({ do: oneOf("reject"), accountId: id, reason }),
  retire: object({ do: oneOf("retire"), accountId: id, reason }),
  reopen: object({ do: oneOf("reopen"), deviceId: id, reason }),
};
const anAct: Check = (x) => oneOf(...Object.keys(ACTS))((x as { do?: unknown } | null)?.do, "do");
/** An act without who asks and when, which the desk adds itself. `Omit` on each kind of act apart, so each keeps its own ID. */
export type ActRequest<A = Act> = A extends Act ? Omit<A, "by" | "at"> : never;
export function actFrom(body: unknown): ActRequest {
  const { do: what } = checked<ActRequest>(anAct, body);
  return checked<ActRequest>(ACTS[what], body);
}

export const bodyOf = (c: Context): Promise<unknown> => c.req.json().catch(() => {
  throw new InputError("the body must be JSON");
});
