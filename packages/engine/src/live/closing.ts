import type { Server } from "node:http";
import type { ServerType } from "@hono/node-server";

/**
 * Stops a server that may be busy (PRD P6): it takes no new connections, answers what it's being asked, and hangs up.
 * Left to itself, Node hangs up only on whoever is silent just then, and goes on answering the others for as long as
 * they keep sending.
 */
export function closed(serving: ServerType): Promise<void> {
  const server = serving as Server; // serve() makes no other kind unless it's asked to
  const { promise, resolve } = Promise.withResolvers<void>();
  server.prependListener("request", (_req, res) => res.setHeader("connection", "close")); // its next answer is its last
  const hangUp = setInterval(() => server.closeIdleConnections(), 50);
  server.close(() => {
    clearInterval(hangUp);
    resolve();
  });
  return promise;
}
