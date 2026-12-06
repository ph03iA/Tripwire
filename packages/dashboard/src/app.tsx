import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { defaultRun, forgetRun, loadRun, loadRuns, useLoad, useRoute } from "./data";
import type { RunSummary } from "./engine";
import { indexRun, type RunIndex } from "./model/run";
import { Account } from "./pages/Account";
import { DecisionPage } from "./pages/Decision";
import { Feed } from "./pages/Feed";
import { Overview } from "./pages/Overview";
import { Patterns } from "./pages/Patterns";
import { href, type Page, type Route } from "./route";
import { Nav } from "./ui/Nav";

// reload: the run's record changed on the server (a person's review), so it's fetched again.
type PageProps<K extends Page["name"]> = { page: Extract<Page, { name: K }>; run: RunIndex; runs: RunSummary[]; reload: () => void };
const PAGES: { [K in Page["name"]]: (p: PageProps<K>) => ReactNode } = {
  overview: (p) => <Overview run={p.run} runs={p.runs} />,
  feed: (p) => <Feed key={p.run.record.runId} run={p.run} />, // a new run starts its playback over
  patterns: (p) => <Patterns key={p.run.record.runId} run={p.run} runs={p.runs} onReviewed={p.reload} />,
  account: (p) => <Account run={p.run} accountId={p.page.accountId} />,
  decision: (p) => <DecisionPage run={p.run} eventId={p.page.eventId} />,
};

export function App() {
  const route = useRoute();
  const runs = useLoad("runs", loadRuns);
  const runId = route.runId ?? (runs.data && defaultRun(runs.data)?.runId);
  const detail = useLoad(runId, loadRun);
  const run = useMemo(() => (detail.data ? indexRun(detail.data) : undefined), [detail.data]);
  const main = useRef<HTMLElement>(null);
  const where = href({ ...(runId ? { runId } : {}), page: route.page });
  useEffect(() => {
    window.scrollTo(0, 0); // a block: newer browsers return a promise from scrollTo, and an effect may return only its cleanup
  }, [where]);
  const reload = () => {
    if (runId) forgetRun(runId);
    detail.reload();
  };

  return (
    <>
      <button className="skip" onClick={() => main.current?.focus()}>Skip to content</button>
      <Nav route={route} runs={runs.data} runId={runId} />
      <main id="main" ref={main} tabIndex={-1}>
        <Body route={route} runs={runs} detail={detail} run={run} reload={reload} />
      </main>
      <footer className="footer wrap">
        <p className="caps">Tripwire · ContextCon 2026 · Remember the attacker</p>
        <p className="caps">Synthetic data · Meko memory · $0 to run</p>
      </footer>
    </>
  );
}

type BodyProps = { route: Route; runs: { data?: RunSummary[]; error?: Error }; detail: { error?: Error }; run?: RunIndex; reload: () => void };

function Body({ route, runs, detail, run, reload }: BodyProps) {
  if (runs.error) return <Notice title="The API isn't answering">Start it with <code>npm run serve</code>, then reload this page.</Notice>;
  if (runs.data?.length === 0) return <Notice title="No runs yet">Make one, for free: <code>npm run replay -- --seed 42 --meko dry</code>, then reload.</Notice>;
  if (detail.error) return <Notice title="That run didn't load">{detail.error.message}</Notice>;
  if (!run || !runs.data) return <Loading />;
  return (PAGES[route.page.name] as (p: PageProps<Page["name"]>) => ReactNode)({ page: route.page, run, runs: runs.data, reload });
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page wrap">
      <section className="notice card" role="alert">
        <h1 className="h3">{title}</h1>
        <p className="muted">{children}</p>
      </section>
    </div>
  );
}

function Loading() {
  return (
    <div className="loading" role="status">
      <span className="caps">Loading the run</span>
      <span className="cursor" aria-hidden="true" />
    </div>
  );
}
