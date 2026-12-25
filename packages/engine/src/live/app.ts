import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { type Answer, CallerError } from "../runner/engine.js";
import { type Mode, withoutAnswer } from "../runner/modes.js";
import { fits, hashOf } from "./analysts.js";
import { accountFrom, bodyOf, eventFrom, InputError, type OutcomeReport, outcomeFrom } from "./input.js";
import type { Log } from "./log.js";
import { openMeters } from "./meters.js";
import type { Service } from "./service.js";

export type LiveDeps = {
  service: Service;
  mode: Mode;
  keys: string[]; // any of them opens the API, so one can be replaced without a gap
  sharing?: boolean; // whether its signals go to Meko
  log: Log;
  now?: () => Date;
};

const MAX_BODY_KB = 256; // room for an account's longest lists

/** What the app does with an event until Tripwire can say. */
type Meanwhile = { eventId: string; answer: Answer };

/**
 * The live API (PRD P3): a customer's profile in, an event in and its answer out, and what happened next. A 4xx is the
 * caller's mistake and changed nothing. On a 503 the caller sends the same request again: if the first one was saved
 * after all, it counts once. About an event, it also says what to do meanwhile (P4).
 */
export function liveApp({ service, mode, keys, sharing = false, log, now = () => new Date() }: LiveDeps) {
  const app = new Hono<{ Variables: { meanwhile?: Meanwhile } }>();
  const meters = openMeters(mode, sharing);
  let check: Promise<unknown> | undefined;
  /**
   * For whoever watches the service: whether the database answers in time. It needs no key and says nothing else. It
   * takes its turn like an event, so it's late when events are, and everyone who asks meanwhile shares that one turn.
   */
  app.get("/health", async (c) => {
    await (check ??= service.waiting().finally(() => (check = undefined)));
    return c.json({ ok: true });
  });
  app.use(meters.count, withKey(keys), bodyLimit({ maxSize: MAX_BODY_KB * 1024, onError: (c) => c.json({ error: `send at most ${MAX_BODY_KB} KB` }, 413) }));
  app.put("/v1/accounts/:id", async (c) => {
    const profile = accountFrom(c.req.param("id"), await bodyOf(c));
    await service.account(profile);
    return c.json({ accountId: profile.id });
  });
  app.post("/v1/events", async (c) => {
    const e = eventFrom(await bodyOf(c), now());
    c.set("meanwhile", { eventId: e.id, answer: withoutAnswer(e, mode) });
    const reply = await service.handle(e);
    meters.answered(reply);
    return c.json({ eventId: e.id, ...reply });
  });
  app.post("/v1/outcomes", async (c) => {
    const report = outcomeFrom(await bodyOf(c));
    if (report.outcome !== "lost") c.set("meanwhile", { eventId: report.eventId, answer: report.outcome === "code_passed" ? "ALLOW" : "REFUSED" });
    return c.json({ eventId: report.eventId, ...(await passOn(report, now(), service)) });
  });
  // Without the database it still says what it counted: that's when somebody looks.
  app.get("/metrics", async (c) => c.text(meters.text(await service.waiting().catch(() => undefined))));
  app.notFound((c) => c.json({ error: "no such route" }, 404));
  app.onError((err, c) => {
    if (err instanceof InputError) return c.json({ error: err.message }, 400);
    if (err instanceof CallerError) return c.json({ error: err.message }, 409);
    log.error(`${c.req.method} ${routePath(c)} failed: ${err.message}`); // the route, since a path can hold a customer's ID
    return c.json({ error: "no answer yet: send it again", ...c.get("meanwhile") }, 503, { "retry-after": "1" });
  });
  return app;
}

/** A code's result changes what the app does with the event; a loss is only heard. */
async function passOn({ eventId, outcome }: OutcomeReport, now: Date, service: Service) {
  if (outcome !== "lost") return { answer: await service.resolve(eventId, outcome === "code_passed") };
  await service.lost(eventId, now.toISOString());
  return {};
}

function withKey(keys: string[]): MiddlewareHandler {
  const known = keys.map(hashOf);
  return async (c, next) => {
    const given = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    if (known.filter((key) => fits(given, key)).length === 0) return c.json({ error: "send an API key: Authorization: Bearer <key>" }, 401);
    await next();
  };
}
