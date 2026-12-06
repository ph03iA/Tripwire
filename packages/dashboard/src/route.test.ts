import assert from "node:assert/strict";
import { test } from "node:test";
import { href, parseRoute, type Route } from "./route";

test("routes: every page, with and without its run, round-trips through its link", () => {
  const routes: Route[] = [
    { page: { name: "overview" } },
    { page: { name: "feed" } },
    { runId: "42-dry-2026-12-05T21-07-51-196Z", page: { name: "overview" } },
    { runId: "42-dry-2026-12-05T21-07-51-196Z", page: { name: "feed" } },
    { runId: "42-on-x", page: { name: "account", accountId: "acc_0076" } },
    { runId: "42-on-x", page: { name: "decision", eventId: "evt_001436" } },
    { runId: "a run/with odd#chars", page: { name: "decision", eventId: "evt 1" } },
    { runId: "42-dry-2026-12-05T21-07-51-196Z", page: { name: "patterns" } },
    { runId: "42-off-x", page: { name: "metrics" } },
  ];
  for (const r of routes) assert.deepEqual(parseRoute(href(r)), r, href(r));
  assert.equal(href(routes[5]!), "#/r/42-on-x/decision/evt_001436");
  assert.equal(href(routes[7]!), "#/r/42-dry-2026-12-05T21-07-51-196Z/patterns");
  assert.equal(href(routes[8]!), "#/r/42-off-x/metrics");
});

test("routes: an empty, unknown, incomplete or malformed hash is the overview", () => {
  for (const hash of ["", "#", "#/", "#/nowhere", "#/r/42-on-x/account", "#/decision", "#/r/%E0%A4%A"]) {
    assert.deepEqual(parseRoute(hash).page, { name: "overview" }, hash);
  }
  assert.deepEqual(parseRoute("#/r/42-on-x/nowhere"), { runId: "42-on-x", page: { name: "overview" } });
});
