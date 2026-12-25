import { memo, type CSSProperties } from "react";
import type { Label } from "../engine";
import { agentScores, type FeedRow } from "../model/feed";
import { AGENT_LABEL, detailLabel, fmtClock, fmtDate, fmtRisk, kindLabel } from "../model/format";
import type { RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { Mark } from "../ui/marks";

type Props = { run: RunIndex; rows: FeedRow[]; truth: boolean; account?: boolean; label: string };

/**
 * Events as the run saw them: when, whose, what, each agent's strongest finding, and the decision. Ground truth, which
 * the agents never saw, is a column of its own, shown only when asked for.
 */
export const EventList = memo(function EventList({ run, rows, truth, account = true, label }: Props) {
  const cols = ["118px", ...(account ? ["84px"] : []), "minmax(0, 1.7fr)", "minmax(0, 1fr)", "124px", ...(truth ? ["118px"] : [])];
  return (
    <div className="events" style={{ "--cols": cols.join(" ") } as CSSProperties}>
      <div className="events__head caps" aria-hidden="true">
        <span>Time (UTC)</span>
        {account && <span>Account</span>}
        <span>Event</span>
        <span>Agents</span>
        <span>Decision</span>
        {truth && <span>Ground truth</span>}
      </div>
      <ol aria-label={label}>
        {rows.map((r) => (
          <EventItem key={r.event.id} run={run} row={r} truth={truth} account={account} />
        ))}
      </ol>
    </div>
  );
});

function EventItem({ run, row, truth, account }: { run: RunIndex; row: FeedRow; truth: boolean; account: boolean }) {
  const e = row.event;
  const to = (page: Page) => href({ runId: run.record.runId, page });
  return (
    <li className={`event${truth && row.label?.attack ? " event--attack" : ""}`}>
      <span className="event__time num">
        {fmtDate(e.ts)} <b>{fmtClock(e.ts, true)}</b>
      </span>
      {account && <a className="event__account mono link" href={to({ name: "account", accountId: e.accountId })}>{e.accountId}</a>}
      <span className="event__what">
        <span className="event__kind">{kindLabel(e)}</span> <span className="muted">{detailLabel(e)}</span>
      </span>
      <span className="event__agents">
        {agentScores(run, row).map((s) => (
          <span key={s.agent} className={`chip${s.type === "pattern_match" ? " chip--meko" : ""}${s.shared ? "" : " chip--quiet"}`}>
            {AGENT_LABEL[s.agent]} <b>{fmtRisk(s.score)}</b>
            {!s.shared && <span className="sr-only">, not shared</span>}
          </span>
        ))}
      </span>
      <span className="event__decision">
        <Verdict row={row} to={to} />
      </span>
      {truth && <span className="event__truth"><Truth label={row.label} /></span>}
    </li>
  );
}

/** The decision, linked to its anatomy; a refusal links to the stop it follows (R2). */
function Verdict({ row, to }: { row: FeedRow; to: (page: Page) => string }) {
  if (row.waiting) return <a className="verdict caps muted" href={to({ name: "decision", eventId: row.event.id })}>code asked</a>;
  if (row.decision) {
    return (
      <a className="verdict" href={to({ name: "decision", eventId: row.event.id })}>
        <Mark kind={row.decision.action} risk={row.decision.risk} />
      </a>
    );
  }
  if (row.denial) {
    return (
      <a className="verdict" href={to({ name: "decision", eventId: row.denial.stopEventId })}>
        <Mark kind="REFUSED" />
        <span className="sr-only">: open the stop it follows</span>
      </a>
    );
  }
  return (
    <span className="muted">
      —<span className="sr-only">no decision</span>
    </span>
  );
}

function Truth({ label }: { label?: Label }) {
  if (!label?.attack) return <span className="muted">customer</span>;
  const role = label.role === "probe" ? " · probe" : "";
  return (
    <span className="truth">
      {label.chainId} · phase {label.step}
      {role}
      {label.takeoverStep ? " · takeover" : ""}
    </span>
  );
}
