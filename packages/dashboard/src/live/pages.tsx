import { useMemo, useState } from "react";
import type { AccountSlice, Case, EventSlice, Logged, SignedIn, Slice } from "../engine";
import { EventList } from "../figures/EventList";
import { feedRows } from "../model/feed";
import { count, detailLabel, fmtCount, fmtTime, kindLabel, sentence } from "../model/format";
import { approver, standingOf } from "../model/patterns";
import type { RunIndex } from "../model/run";
import { Account } from "../pages/Account";
import { DecisionPage } from "../pages/Decision";
import { Chips, Closing, Fact, StandingFact, WouldHave } from "../pages/Patterns";
import { FigLabel, SectionHead } from "../ui/marks";
import { useTitle } from "../ui/motion";
import { Notice } from "../ui/status";
import { asRun } from "./api";
import { Acts, LogLines, to, type Choice } from "./parts";

const MODE: Record<SignedIn["mode"], string> = {
  shadow: "Tripwire is in shadow mode: it stops nobody and asks for no codes, so this is what it would have done.",
  "step-up": "Tripwire is in step-up mode: it asks for one-time codes, and where it would block it asks for a code too.",
  enforce: "Tripwire is in enforce mode: it asks for one-time codes, and it blocks.",
};

/** What waits for a person, what Tripwire stopped or asked a code for lately, and what it has learned. */
export function Home({ slice, mode }: { slice: Slice; mode: SignedIn["mode"] }) {
  useTitle("Desk");
  const run = useMemo(() => asRun(slice), [slice]);
  const { rows } = feedRows(run, run.end, { action: "flagged" }, 100);
  const cases = slice.cases ?? [];
  const [drafts, used] = [cases.filter((k) => k.status === "draft"), cases.filter((k) => k.standing && k.standing !== "retired")];
  const done = cases.filter((k) => k.status === "rejected" || k.standing === "retired");
  return (
    <div className="page wrap">
      <header className="page-head">
        <FigLabel n="1">The desk</FigLabel>
        <h1 className="h1">{drafts.length === 0 ? "Nothing waits" : `${count(drafts.length, "case")} ${drafts.length === 1 ? "waits" : "wait"}`}<br /><span className="muted">for a person.</span></h1>
        <p className="lede">{MODE[mode]}</p>
      </header>
      <section className="page-section" aria-labelledby="waiting">
        <SectionHead id="waiting" n="1.1" title="Waiting for a person" note={count(drafts.length, "draft")} />
        <Cases cases={drafts} empty="Every case has been approved or rejected." note={(k) => sentence(k.waits ?? "")} />
      </section>
      <section className="page-section" aria-labelledby="latest">
        <SectionHead id="latest" n="1.2" title="Codes, blocks and refusals" note={`the latest ${fmtCount(rows.length)}`} />
        {rows.length === 0 ? <p className="card card--dashed empty muted">Tripwire hasn't flagged anything yet.</p>
          : <EventList run={run} rows={rows} truth={false} label="The latest codes, blocks and refusals, newest first" />}
      </section>
      <section className="page-section" aria-labelledby="patterns">
        <SectionHead id="patterns" n="1.3" title="Patterns in use" note={count(used.length, "pattern")} />
        <Cases cases={used} empty="No pattern is in use yet." note={(k) => <>{standingOf(k)!.word}, approved by {approver(k)}</>} />
        {done.length > 0 && (
          <>
            <h3 className="h3 desk-more">Rejected or retired</h3>
            <Cases cases={done} empty="" note={(k) => (k.standing ? `Retired: ${standingOf(k)!.note}` : `Rejected by ${approver(k)}: ${k.review?.reason}`)} />
          </>
        )}
      </section>
    </div>
  );
}

function Cases({ cases, note, empty }: { cases: Case[]; note: (k: Case) => React.ReactNode; empty: string }) {
  if (cases.length === 0) return <p className="card card--dashed empty muted">{empty}</p>;
  return (
    <ol className="entries">
      {cases.map((k) => (
        <li key={k.accountId} className="entries__row">
          <a className="link mono" href={to({ name: "account", accountId: k.accountId })}>{k.accountId}</a>
          <span>{k.title}</span>
          <span className="muted">{note(k)}</span>
          <span className="muted num">{fmtTime(k.review?.at ?? k.closedAt)}</span>
        </li>
      ))}
    </ol>
  );
}

type Reviewing = { reviewer: boolean; onDone: (said: string) => void };

/** One customer: what holds their devices, their case, what a reviewer can do about either, and their timeline. */
export function AccountDesk({ id, slice, reviewer, reload }: { id: string; slice: AccountSlice; reviewer: boolean; reload: () => void }) {
  const run = useMemo(() => asRun(slice), [slice]);
  const [said, setSaid] = useState("");
  if (!run.eventsOf.has(id)) return <Notice title={`Nothing has happened on ${id} yet`}>Tripwire knows this customer, and has had no event about them.</Notice>;
  const onDone = (what: string) => {
    setSaid(what);
    reload();
  };
  const own = run.caseOf.get(id);
  return (
    <>
      <Account run={run} accountId={id}>
        <p className="patterns-said" role="status">{said}</p>
        <div className="desk-now">
          {slice.waiting.map((e) => run.event.get(e)!).map((e) => (
            <p key={e.id} className="card card--dashed desk-now__item">Waiting for its one-time code: {kindLabel(e)} <span className="muted">{detailLabel(e)}, {fmtTime(e.ts)}</span></p>
          ))}
          {slice.locks.map((l) => <Stopped key={l.deviceId} lock={l} id={id} reviewer={reviewer} onDone={onDone} />)}
          {own && <CaseCard run={run} k={own} reviewer={reviewer} onDone={onDone} />}
        </div>
      </Account>
      <LogSection lines={slice.log} title="The log on this account" />
    </>
  );
}

/** A stopped device, and what it takes to get it going again (R2). A person can only let it try once more: the code decides. */
function Stopped({ lock: l, id, reviewer, onDone }: Reviewing & { lock: AccountSlice["locks"][number]; id: string }) {
  const again: Choice = {
    label: "Give it one more code", done: `${l.deviceId} gets one more code when it comes back to ${l.accountId}.`, act: (reason) => ({ do: "reopen", deviceId: l.deviceId, reason }),
    says: `The next time ${l.deviceId} comes back to ${l.accountId}, a code goes to the phone registered there. Passed, the device is cleared and the pattern learned from its stop is retired. Failed, it's stopped again.`,
  };
  return (
    <section className="card desk-now__item" aria-label={`Stopped device ${l.deviceId}`}>
      <p>
        <b className="mono">{l.deviceId}</b> was stopped at <a className="link mono" href={to({ name: "decision", eventId: l.stopEventId })}>{l.stopEventId}</a>
        {l.accountId !== id && <> on <a className="link mono" href={to({ name: "account", accountId: l.accountId })}>{l.accountId}</a></>}, and is refused on every account.{" "}
        {l.answered ? "It didn't pass its code." : `If it comes back to ${l.accountId}, it gets one code to clear itself.`}
      </p>
      {reviewer && l.answered && <Acts choices={[again]} onDone={onDone} />}
    </section>
  );
}

const REASON: Record<Case["reason"], string> = { stopped: "after the stop", "money lost": "after the money was lost" };
const BADGE = (k: Case) => (k.status === "draft" ? "Waiting for a person" : k.status === "rejected" ? "Rejected" : standingOf(k)!.word);

/** The account's case (L1): the pattern drafted from it, which customers it would have hit, and who said what about it. */
function CaseCard({ run, k, reviewer, onDone }: Reviewing & { run: RunIndex; k: Case }) {
  const ctx = { run, to };
  return (
    <article className="draft card" aria-labelledby="case">
      <p className="draft__top caps">
        <span className="draft__badge">{BADGE(k)}</span>
        <span className="muted">Case closed {fmtTime(k.closedAt)} · {REASON[k.reason]}</span>
      </p>
      <h2 className="h3" id="case">{k.title}</h2>
      <Chips k={k} />
      <dl className="facts">
        <Fact label="Closed by"><Closing {...ctx} k={k} /></Fact>
        <Fact label="Would have matched"><WouldHave {...ctx} ids={k.wouldHaveMatched} /></Fact>
        {k.waits && <Fact label="Why it waits">{sentence(k.waits)}</Fact>}
        {k.review && <Fact label={k.status === "approved" ? "Approved by" : "Rejected by"}>{approver(k)} <span className="muted">· {fmtTime(k.review.at)} · {k.review.reason}</span></Fact>}
        <StandingFact to={to} k={k} />
      </dl>
      {reviewer && <Acts key={`${k.status} ${k.standing}`} choices={choicesOn(k)} onDone={onDone} />}
    </article>
  );
}

function choicesOn(k: Case): Choice[] {
  const { accountId } = k;
  if (k.status === "draft") {
    const then = k.wouldHaveMatched.length > 0 ? "It would have matched other customers, so a match asks for a code until one fails it." : "A match is blocked.";
    return [
      { label: "Approve", done: `The pattern of ${accountId} is in use.`, act: (reason) => ({ do: "approve", accountId, reason }),
        says: `Approve it if this was an attack: from now on Tripwire looks for the pattern on every account. ${then}` },
      { label: "Reject", done: `The draft of ${accountId} is rejected.`, act: (reason) => ({ do: "reject", accountId, reason }),
        says: "Reject it if this was the customer, or if the pattern would hit too many of them. The case ends without a pattern, and that's final." },
    ];
  }
  if (k.status === "rejected" || k.standing === "retired") return [];
  return [{ label: "Take it out of use", done: `The pattern of ${accountId} is out of use.`, act: (reason) => ({ do: "retire", accountId, reason }),
    says: "From now on the pattern matches nothing, and that's final." }];
}

/** One event: its decision taken apart, as on a replay. */
export function EventDesk({ id, slice }: { id: string; slice: EventSlice }) {
  const run = useMemo(() => asRun(slice), [slice]);
  return (
    <>
      <DecisionPage run={run} eventId={id} />
      {slice.log.length > 0 && <LogSection lines={slice.log} title="The log on this event" />}
    </>
  );
}

const LogSection = ({ lines, title }: { lines: Logged[]; title: string }) => (
  <section className="wrap desk-log" aria-labelledby="log">
    <h2 className="h3" id="log">{title}</h2>
    <LogLines lines={lines} empty="Nobody has approved, rejected or changed anything here." />
  </section>
);

export function Log({ lines }: { lines: Logged[] }) {
  useTitle("Log");
  return (
    <div className="page wrap">
      <header className="page-head">
        <FigLabel n="2">The log</FigLabel>
        <h1 className="h1">Who did what.<br /><span className="muted">And why.</span></h1>
        <p className="lede">Every pattern approved, rejected, proved or retired, and every device given one more code, whether a person did it or Tripwire itself. The desk can't change or remove a line.</p>
      </header>
      <LogLines lines={lines} empty="Nothing has been approved, rejected or changed yet." />
    </div>
  );
}
