/** A page of the dashboard. Every link carries its run, so a link to a decision opens that run's decision. */
export type Page =
  | { name: "overview" }
  | { name: "feed" }
  | { name: "patterns" }
  | { name: "metrics" }
  | { name: "account"; accountId: string }
  | { name: "decision"; eventId: string };
export type Route = { runId?: string; page: Page };

/**
 * Hash routes, so every page also works as static files (U7): `#/`, `#/feed`, or with a run `#/r/<run>`,
 * `#/r/<run>/feed`, `#/r/<run>/patterns`, `#/r/<run>/metrics`, `#/r/<run>/account/<account>`, `#/r/<run>/decision/<event>`. Anything else is
 * the overview.
 */
export function parseRoute(hash: string): Route {
  const parts = segments(hash);
  const runId = parts[0] === "r" ? parts[1] : undefined;
  const [name, id] = runId ? parts.slice(2) : parts;
  return { ...(runId ? { runId } : {}), page: pageOf(name, id) };
}

export function href({ runId, page }: Route): string {
  const run = runId ? `r/${encodeURIComponent(runId)}/` : "";
  return `#/${run}${pagePath(page)}`;
}

function segments(hash: string): string[] {
  try {
    return hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return []; // a malformed escape: the overview
  }
}

function pageOf(name: string | undefined, id: string | undefined): Page {
  if (name === "feed") return { name: "feed" };
  if (name === "patterns") return { name: "patterns" };
  if (name === "metrics") return { name: "metrics" };
  if (name === "account" && id) return { name: "account", accountId: id };
  if (name === "decision" && id) return { name: "decision", eventId: id };
  return { name: "overview" };
}

const PATHS: { [K in Page["name"]]: (page: Extract<Page, { name: K }>) => string } = {
  overview: () => "",
  feed: () => "feed",
  patterns: () => "patterns",
  metrics: () => "metrics",
  account: (p) => `account/${encodeURIComponent(p.accountId)}`,
  decision: (p) => `decision/${encodeURIComponent(p.eventId)}`,
};
const pagePath = (page: Page) => (PATHS[page.name] as (p: Page) => string)(page);
