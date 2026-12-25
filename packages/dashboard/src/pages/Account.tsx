import { useMemo, useState, type ReactNode } from "react";
import { EventList } from "../figures/EventList";
import { Lanes } from "../figures/Lanes";
import { accountView, type AccountView } from "../model/account";
import { SCENARIO_NAME } from "../model/chains";
import { fmtCount, fmtTime } from "../model/format";
import { isLive, type RunIndex } from "../model/run";
import { href } from "../route";
import { Toggle } from "../ui/controls";
import { FigLabel, PillLink } from "../ui/marks";
import { useTitle } from "../ui/motion";

/** One account's timeline (U2): what each agent found and what was decided, with the planted attack apart. The desk adds what a reviewer can do, above it. */
export function Account({ run, accountId, children }: { run: RunIndex; accountId: string; children?: ReactNode }) {
  useTitle(`Account ${accountId}`);
  const view = useMemo(() => accountView(run, accountId), [run, accountId]);
  const known = run.label.size > 0; // nobody knows the ground truth about a real customer
  const [truth, setTruth] = useState(known);
  if (!view) {
    return (
      <div className="page wrap">
        <section className="notice card" role="alert">
          <h1 className="h3">No account {accountId} in this run</h1>
          <PillLink href={href({ runId: run.record.runId, page: { name: "feed" } })} ghost>Open the live feed</PillLink>
        </section>
      </div>
    );
  }
  const quiet = view.decisions.length + view.refused.length + view.truth.length + view.lanes.reduce((n, l) => n + l.marks.length, 0) === 0;
  return (
    <div className="page wrap account-page">
      <header className="section__head">
        <FigLabel n="2.1">Account timeline</FigLabel>
        <h1 className="h1 account-page__id">{accountId}</h1>
        <Facts run={run} view={view} truth={truth} />
      </header>
      {children}
      <div className="account-page__bar">
        <p className="muted">
          {fmtTime(view.domain[0])} to {fmtTime(view.domain[1])}{quiet ? ": nothing was found on this account" : ", where the findings and decisions are"}. Dots
          are findings, sized by score: filled when shared as a signal, violet for a learned pattern.
          {truth && view.truth.length > 0 && " The hatched band numbers the planted attack's phases, which the agents never saw."}
        </p>
        {known && <Toggle checked={truth} onChange={setTruth}>Ground truth</Toggle>}
      </div>
      <Lanes view={view} truth={truth} />
      <h2 className="h3 account-page__list">{isLive(run) ? "Its latest events" : "Every event"}, oldest first</h2>
      <EventList run={run} rows={view.rows} truth={truth} account={false} label="The account's events, oldest first" />
    </div>
  );
}

/** What's known about the account, and in a replay which attack was planted on it. */
function Facts({ run, view, truth }: { run: RunIndex; view: AccountView; truth: boolean }) {
  const p = view.profile;
  const scenarios = [...new Set(view.truth.map((m) => run.label.get(m.eventId)?.scenario))].flatMap((s) => (s ? [SCENARIO_NAME[s]] : []));
  return (
    <ul className="account-page__facts">
      {p && <li className="chip">home <b>{p.home.city}</b></li>}
      {p && <li className="chip">known devices <b>{p.knownDevices.length}</b></li>}
      {p && <li className="chip">known payees <b>{p.knownPayees.length}</b></li>}
      <li className="chip">{isLive(run) ? "latest events" : "events"} <b>{fmtCount(view.rows.length)}</b></li>
      <li className="chip">decisions <b>{fmtCount(view.decisions.length)}</b></li>
      {truth && scenarios.map((s) => <li key={s} className="chip truth">ground truth: <b>{s}</b></li>)}
    </ul>
  );
}
