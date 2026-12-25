import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
import { CallerError } from "../runner/engine.js";
import type { Mode } from "../runner/modes.js";
import { type Analyst, openSessions } from "./analysts.js";
import { actFrom, bodyOf, idFrom, InputError, signInFrom } from "./input.js";
import type { Log } from "./log.js";
import type { Service } from "./service.js";

export type DeskDeps = {
  service: Pick<Service, "read" | "act">;
  analysts: Analyst[];
  mode: Mode;
  log: Log;
  pages?: string; // the folder with the built dashboard
  now?: () => Date;
};
/** Who's signed in, as the page sees it. */
export type SignedIn = { name: string; role: Analyst["role"]; mode: Mode };

/** Only over https, or on this computer, to this server and no other page: no script reads it, and no other site's request carries it. */
const COOKIE = { name: "tripwire", options: { prefix: "host", httpOnly: true, secure: true, sameSite: "Strict", path: "/" } } as const;
/** The pages load nothing from anywhere else. The small fonts are inside the stylesheet. TLS, and so HSTS, is the proxy's. */
const HEADERS = secureHeaders({ strictTransportSecurity: false,
  contentSecurityPolicy: { defaultSrc: ["'self'"], fontSrc: ["'self'", "data:"], imgSrc: ["'self'", "data:"], frameAncestors: ["'none'"], formAction: ["'self'"], baseUri: ["'none'"] } });

/**
 * The analysts' desk (PRD P5): the dashboard's live view and its API, on a port of its own, so the app's keys don't open
 * it and a session doesn't open the app's API. Everything under /desk needs a session, and every change a reviewer's.
 */
export function deskApp({ service, analysts, mode, log, pages, now = () => new Date() }: DeskDeps) {
  const sessions = openSessions(analysts, () => now().getTime());
  const app = new Hono<{ Variables: { analyst: Analyst } }>();
  const session = (c: Context) => getCookie(c, COOKIE.name, COOKIE.options.prefix);
  const signedIn = ({ name, role }: Analyst): SignedIn => ({ name, role, mode });

  app.use(HEADERS);
  // What the desk shows is about customers, so no browser or proxy keeps it.
  app.use("/desk/*", cached("no-store"), bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "send at most 4 KB" }, 413) }), sentAsJson);
  app.post("/desk/session", async (c) => {
    const { name, password } = signInFrom(await bodyOf(c));
    const opened = sessions.signIn(name.trim().toLowerCase(), password);
    if (!opened) return c.json({ error: "that name and password don't belong together" }, 401);
    setCookie(c, COOKIE.name, opened.id, COOKIE.options);
    log.info(`${opened.analyst.name} signed in`);
    return c.json(signedIn(opened.analyst));
  });
  /** Every route from here on. */
  app.use("/desk/*", async (c, next) => {
    const analyst = sessions.analyst(session(c));
    if (!analyst) return c.json({ error: "sign in first" }, 401);
    c.set("analyst", analyst);
    await next();
  });
  app.get("/desk/session", (c) => c.json(signedIn(c.get("analyst"))));
  app.delete("/desk/session", (c) => {
    sessions.signOut(session(c));
    deleteCookie(c, COOKIE.name, COOKIE.options);
    return c.json({});
  });
  app.get("/desk", async (c) => c.json(await service.read((desk) => desk.home())));
  app.get("/desk/log", async (c) => c.json(await service.read((desk) => desk.log())));
  app.get("/desk/accounts/:id", async (c) => {
    const id = idFrom(c.req.param("id"), "the account");
    return found(c, await service.read((desk) => desk.account(id)));
  });
  app.get("/desk/events/:id", async (c) => {
    const id = idFrom(c.req.param("id"), "the event");
    return found(c, await service.read((desk) => desk.event(id)));
  });
  app.post("/desk/acts", async (c) => {
    const { name, role } = c.get("analyst");
    if (role !== "reviewer") return c.json({ error: "only a reviewer can do that" }, 403);
    await service.act({ ...actFrom(await bodyOf(c)), by: name, at: now().toISOString() });
    return c.json({});
  });
  // The page is asked for anew each time: it names its scripts by their contents, so after an update a kept one would ask for scripts that are gone.
  if (pages) app.get("/", cached("no-cache")).get("*", serveStatic({ root: pages, index: "live.html" }));
  app.notFound((c) => c.json({ error: "no such page" }, 404));
  app.onError((err, c) => {
    if (err instanceof InputError) return c.json({ error: err.message }, 400);
    if (err instanceof CallerError) return c.json({ error: err.message }, 409);
    log.error(`${c.req.method} ${routePath(c)} failed: ${err.message}`); // the route, since a path can hold a customer's ID
    return c.json({ error: "Tripwire couldn't do that just now: try again" }, 503);
  });
  return app;
}

const found = (c: Context, part: object | undefined) => (part ? c.json(part) : c.json({ error: "nothing on record under that ID" }, 404));

/** How long a browser may keep an answer. */
const cached = (how: string): MiddlewareHandler => async (c, next) => {
  await next();
  c.header("cache-control", how);
};

/** Another site's form can't send JSON, so with the cookie's rule that's a second lock on the same door. */
const sentAsJson: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "POST" && !c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "send JSON" }, 415);
  await next();
};
