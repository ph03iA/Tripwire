import type { RunSummary } from "../engine";
import { isHeldOut, runLabel } from "../model/format";
import { href, type Page, type Route } from "../route";
import { GitHubMark, Logo, ModeBadge } from "./marks";

type Props = { route: Route; runs?: RunSummary[]; runId?: string };

export function Nav({ route, runs, runId }: Props) {
  const to = (page: Page) => href({ ...(runId ? { runId } : {}), page });
  const current = (name: Page["name"]) => (route.page.name === name ? "page" : undefined);
  return (
    <header className="nav-wrap">
      <nav className="nav" aria-label="Main">
        <a className="nav__brand" href={to({ name: "overview" })} aria-label="Tripwire, overview">
          <Logo />
          <span>TRIPWIRE</span>
        </a>
        <a href={to({ name: "overview" })} aria-current={current("overview")}>Overview</a>
        <a href={to({ name: "feed" })} aria-current={current("feed")}>
          <span className="nav__wide">Live feed</span>
          <span className="nav__narrow">Feed</span>
        </a>
        <a href={to({ name: "patterns" })} aria-current={current("patterns")}>Patterns</a>
        <a href={to({ name: "metrics" })} aria-current={current("metrics")}>Metrics</a>
        <a className="nav__repo" href="https://github.com/ph03iA/Tripwire" aria-label="Tripwire on GitHub">
          <GitHubMark />
          <span className="nav__wide">GitHub</span>
        </a>
        {runs && runs.length > 0 && <RunPicker runs={runs} runId={runId} page={route.page} />}
      </nav>
    </header>
  );
}

const Runs = ({ runs }: { runs: RunSummary[] }) => runs.map((r) => <option key={r.runId} value={r.runId}>{runLabel(r)}</option>);

/** Switching runs keeps the page: the same account or event, in the other run. */
function RunPicker({ runs, runId, page }: { runs: RunSummary[]; runId?: string; page: Page }) {
  const run = runs.find((r) => r.runId === runId);
  const heldOut = runs.filter(isHeldOut);
  return (
    <label className="picker">
      {run && <ModeBadge mode={run.meko} />}
      <span className="sr-only">Run</span>
      <select value={runId} onChange={(e) => (location.hash = href({ runId: e.target.value, page }))}>
        <Runs runs={runs.filter((r) => !isHeldOut(r))} />
        {heldOut.length > 0 && <optgroup label="Streams kept out of tuning"><Runs runs={heldOut} /></optgroup>}
      </select>
    </label>
  );
}
