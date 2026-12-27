import { useMemo, useState, type ReactNode } from "react";
import { DEMO, reviewCase } from "../data";
import type { Case, RunSummary } from "../engine";
import { count, fmtCount, fmtTime, kindLabel, runLabel } from "../model/format";
import { approver, INDICATOR, onEvidence, patternBook, reviewable, standingOf, type BoostedRule, type LearnedPattern, type PatternBook, type PatternUse } from "../model/patterns";
import type { Decoys } from "../model/repeat";
import { isLive, type RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { FigLabel, Mark, PillLink, SectionHead } from "../ui/marks";
import { useTitle } from "../ui/motion";

type To = (page: Page) => string;
type Ctx = { run: RunIndex; to: To };
type Done = (message: string) => void;
type Step = { at: "idle"; back?: boolean } | { at: "confirm" | "sending"; approve: boolean } | { at: "failed"; error: string };

const CLOSED: Record<Case["reason"], string> = { stopped: "after the stop", "money lost": "after the money was lost" };
const MAX_REASON = 500; // the server's limit
// Only a dry learning run has drafts it can't review: a run that isn't live has no Meko to review them in.
const NO_REVIEW = "A review changes Meko, so only a live learning run's drafts can be reviewed here. This dry run's Meko was in-process, and it ended with the run.";
const NO_SERVER = "This is the static demo, with no server behind it. A review changes Meko, so a person makes it in a local copy of Tripwire (npm run serve).";

/** U4, L3 and L7: the drafts waiting for a person, the approved patterns and where each was used, the drafts rejected, and the rules a loss boosted. */
export function Patterns({ run, runs, onReviewed }: { run: RunIndex; runs: RunSummary[]; onReviewed: () => void }) {
  useTitle("Patterns");
  const book = useMemo(() => patternBook(run), [run]);
  const [said, setSaid] = useState(""); // the server's answer to the last review: by now its case has left the queue
  const ctx: Ctx = { run, to: (page) => href({ runId: run.record.runId, page }) };
  const done: Done = (message) => {
    setSaid(message);
    onReviewed();
  };
  return (
    <div className="page wrap patterns-page">
      <Head run={run} book={book} />
      {book ? (
        <>
          <Queue {...ctx} drafts={book.drafts} said={said} onDone={done} />
          <Library {...ctx} book={book} />
          <Rejected {...ctx} rejected={book.rejected} />
          {book.boosts && <Boosts {...ctx} boosts={book.boosts} />}
        </>
      ) : (
        <NoLearning runs={runs} />
      )}
    </div>
  );
}

function Head({ run, book }: { run: RunIndex; book?: PatternBook }) {
  return (
    <header className="page-head">
      <FigLabel n="4.1">{`Patterns · ${runLabel({ ...run.record, learning: Boolean(run.record.learning) })}`}</FigLabel>
      <h1 className="h1">Learned once.<br /><span className="muted">Used after.</span></h1>
      <div className="page-head__row">
        <p className="lede">
          Each closed case is written up as a draft pattern: after a stop, or when a customer reports the money lost. It's approved by an outcome that
          confirms the attack (a failed code, or the reported loss) or by a person, and only then saved as a Meko memory. From then on the agents look for
          it: at a login from the same rare browser, a payment to the same payee, or the last step of the same sequence.
        </p>
        {book && (
          <dl className="tally">
            <Tally n={book.approved.length} label="approved" />
            <Tally n={book.drafts.length} label="waiting" />
            <Tally n={book.rejected.length} label="rejected" />
          </dl>
        )}
      </div>
    </header>
  );
}

const Tally = ({ n, label }: { n: number; label: string }) => (
  <div className="tally__item">
    <dt className="caps muted">{label}</dt>
    <dd className="tally__n num">{fmtCount(n)}</dd>
  </div>
);

function Queue({ run, to, drafts, said, onDone }: Ctx & { drafts: Case[]; said: string; onDone: Done }) {
  return (
    <section className="page-section" aria-labelledby="queue">
      <SectionHead id="queue" n="4.2" title="Waiting for a person" note={count(drafts.length, "draft")} />
      <p className="patterns-said" role="status">{said}</p>
      {drafts.length === 0 ? (
        <p className="card card--dashed empty muted">No draft is waiting: every case has been approved or rejected.</p>
      ) : (
        <ol className="drafts">
          {drafts.map((k) => (
            <li key={k.accountId}>
              <Draft run={run} to={to} k={k} onDone={onDone} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Draft({ run, to, k, onDone }: Ctx & { k: Case; onDone: Done }) {
  return (
    <article className="draft card" aria-labelledby={`draft-${k.accountId}`}>
      <p className="draft__top caps">
        <span className="draft__badge">Waiting</span>
        <span className="muted">Closed {fmtTime(k.closedAt)} · {CLOSED[k.reason]}</span>
      </p>
      <h3 className="h3" id={`draft-${k.accountId}`}>{k.title}</h3>
      <Chips k={k} />
      <dl className="facts">
        <Fact label="Case"><a className="link mono" href={to({ name: "account", accountId: k.accountId })}>{k.accountId}</a></Fact>
        <Fact label="Closed by"><Closing run={run} to={to} k={k} /></Fact>
        <Fact label="Would have matched"><WouldHave run={run} to={to} ids={k.wouldHaveMatched} /></Fact>
        {k.waits && <Fact label="Why it waits">{k.waits}</Fact>}
        <Fact label="Drafted by">
          <span className="mono">{k.draftedBy}</span> · {count(k.versions.draft.length, "version")}
          {k.fallback && <span className="muted"> · {k.fallback}</span>}
        </Fact>
      </dl>
      <Review run={run} k={k} onDone={onDone} />
    </article>
  );
}

export const Chips = ({ k }: { k: Case }) => (
  <ul className="beat__chips" aria-label="What the pattern looks for">
    {k.keys.map((key) => <li key={key} className="chip chip--wrap">{INDICATOR[key](k)}</li>)}
  </ul>
);

export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="facts__row">
    <dt className="caps muted">{label}</dt>
    <dd>{children}</dd>
  </div>
);

/** The event that closed the case: the stop, or the payment that went through, linked to its decision. */
export function Closing({ run, to, k }: Ctx & { k: Case }) {
  const [e, d] = [run.event.get(k.closedBy), run.decision.get(k.closedBy)];
  if (!e) return <span className="mono">{k.closedBy}</span>;
  const what = <>{kindLabel(e)} <span className="muted num">{fmtTime(e.ts)}</span></>;
  if (!d) return <span>{what}</span>;
  return (
    <a className="closing" href={to({ name: "decision", eventId: e.id })}>
      <span className="link">{what}</span>
      <Mark kind={d.action} risk={d.risk} />
    </a>
  );
}

const EXAMPLES = 5;

/** What the approver sees (L3): events on other accounts, up to the close, that the pattern would have matched. A broad one matches a hundred. */
export function WouldHave({ run, to, ids }: Ctx & { ids: string[] }) {
  if (ids.length === 0) return <span className="muted">nothing on another account</span>;
  const accounts = new Set(ids.map((id) => run.event.get(id)?.accountId)).size;
  const where = isLive(run) ? "other accounts" : count(accounts, "other account"); // the desk has only the examples below
  return (
    <ul className="would">
      <li>{count(ids.length, "event")} on {where}</li>
      {ids.slice(0, EXAMPLES).map((id) => {
        const e = run.event.get(id);
        if (!e) return <li key={id} className="mono">{id}</li>;
        return (
          <li key={id}>
            <a className="link mono" href={to({ name: "account", accountId: e.accountId })}>{e.accountId}</a> {kindLabel(e)} <span className="muted num">{fmtTime(e.ts)}</span>
          </li>
        );
      })}
      {ids.length > EXAMPLES && <li className="muted">and {fmtCount(ids.length - EXAMPLES)} more</li>}
    </ul>
  );
}

/** L3: approve or reject, each confirmed once, since a review is final and a promoted pattern can't be deleted (K7). */
function Review({ run, k, onDone }: { run: RunIndex; k: Case; onDone: Done }) {
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<Step>({ at: "idle" });
  if (DEMO || !reviewable(run.record)) return <ReviewOff id={`why-${k.accountId}`} why={DEMO ? NO_SERVER : NO_REVIEW} />;
  const send = (approve: boolean) => {
    setStep({ at: "sending", approve });
    const why = reason.trim();
    reviewCase(run.record.runId, k.accountId, { approve, ...(why ? { reason: why } : {}) }).then(
      (answer) => {
        setStep({ at: "idle" });
        onDone(answer.message);
      },
      (err: Error) => setStep({ at: "failed", error: err instanceof TypeError ? "The API didn't answer: is npm run serve still running?" : err.message }),
    );
  };
  const asking = step.at === "confirm" || step.at === "sending";
  return (
    <div className="review">
      <label className="review__reason">
        <span className="caps muted">Reason, optional</span>
        <textarea rows={2} maxLength={MAX_REASON} value={reason} onChange={(e) => setReason(e.target.value)} disabled={step.at === "sending"} />
      </label>
      {asking ? (
        <Confirm approve={step.approve} sending={step.at === "sending"} datapack={run.record.learning?.datapack ?? "the run's patterns datapack"}
          onYes={() => send(step.approve)} onNo={() => setStep({ at: "idle", back: true })} />
      ) : (
        <Choose back={step.at === "idle" && step.back === true} onPick={(approve) => setStep({ at: "confirm", approve })} />
      )}
      {step.at === "failed" && <p className="review__error" role="alert">{step.error}</p>}
    </div>
  );
}

function Choose({ back, onPick }: { back: boolean; onPick: (approve: boolean) => void }) {
  return (
    <div className="review__buttons">
      <button className="pill pill--small pill--solid" onClick={() => onPick(true)} autoFocus={back}>Approve</button>
      <button className="pill pill--small pill--ghost" onClick={() => onPick(false)}>Reject</button>
    </div>
  );
}

type ConfirmProps = { approve: boolean; sending: boolean; datapack: string; onYes: () => void; onNo: () => void };

function Confirm({ approve, sending, datapack, onYes, onNo }: ConfirmProps) {
  const yes = approve ? "Promote it" : "Reject it";
  return (
    <div className="review__confirm">
      <p>
        {approve
          ? `Approve: the pattern is promoted to Meko memory in ${datapack}, and a promoted pattern can't be deleted.`
          : "Reject: the case closes without a pattern, and a review can't be changed."}
      </p>
      <div className="review__buttons">
        <button className={`pill pill--small ${approve ? "pill--solid" : "pill--ghost"}`} onClick={onYes} disabled={sending} autoFocus>
          {sending ? "Sending…" : yes}
        </button>
        <button className="pill pill--small pill--ghost" onClick={onNo} disabled={sending}>Cancel</button>
      </div>
    </div>
  );
}

function ReviewOff({ id, why }: { id: string; why: string }) {
  return (
    <div className="review">
      <div className="review__buttons">
        <button className="pill pill--small pill--solid" disabled aria-describedby={id}>Approve</button>
        <button className="pill pill--small pill--ghost" disabled aria-describedby={id}>Reject</button>
      </div>
      <p className="review__why muted" id={id}>{why}</p>
    </div>
  );
}

function Library({ run, to, book }: Ctx & { book: PatternBook }) {
  const searches = count(book.searches, "pattern search", "pattern searches");
  return (
    <section className="page-section" aria-labelledby="library">
      <SectionHead id="library" n="4.3" title="The library" note={`${count(book.approved.length, "approved pattern")} · ${searches}`} />
      {book.approved.length === 0 ? (
        <p className="card card--dashed empty muted">No pattern has been approved in this run.</p>
      ) : (
        <ol className="library">
          {book.approved.map((p) => (
            <li key={p.memoryId}>
              <Learned run={run} to={to} p={p} searches={book.searches} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Learned({ run, to, p, searches }: Ctx & { p: LearnedPattern; searches: number }) {
  const k = p.case;
  return (
    <article className="learned card" aria-labelledby={`pattern-${p.memoryId}`}>
      <p className="learned__top caps">
        <span className="chip chip--meko chip--wrap">{p.memoryId}</span>
        {k.review && <span className="muted">Approved {fmtTime(k.review.at)}</span>}
      </p>
      <h3 className="h3" id={`pattern-${p.memoryId}`}>{k.title}</h3>
      <Chips k={k} />
      <dl className="facts">
        <Fact label="Case"><a className="link mono" href={to({ name: "account", accountId: k.accountId })}>{k.accountId}</a> <span className="muted">· closed {CLOSED[k.reason]}</span></Fact>
        <Fact label="Closed by"><Closing run={run} to={to} k={k} /></Fact>
        <Fact label="Approved by">{approver(k)}{onEvidence(k)}</Fact>
        <StandingFact to={to} k={k} />
        {k.review?.approvalConversation && <Fact label="Approval"><code className="learned__id">{k.review.approvalConversation}</code></Fact>}
      </dl>
      <Reuse to={to} p={p} searches={searches} />
    </article>
  );
}

/** Where the pattern stands (L6), linked to the event that proved or retired it. */
export function StandingFact({ to, k }: { to: To; k: Case }) {
  const s = standingOf(k);
  if (!s) return null;
  return (
    <Fact label="Standing">
      {s.word} <span className="muted">· {s.note}</span>
      {s.eventId && <> <a className="link mono" href={to({ name: "decision", eventId: s.eventId })}>{s.eventId}</a></>}
    </Fact>
  );
}

/** Where the pattern was used (U4): the events it matched, and how often the agents' searches returned it. */
function Reuse({ to, p, searches }: { to: To; p: LearnedPattern; searches: number }) {
  const n = p.matches.length;
  return (
    <div className="reuse">
      <p className="reuse__head">
        <span className="reuse__n num">{fmtCount(n)}</span>
        <span>
          {n === 1 ? "event matched" : "events matched"}
          <span className="muted"> · returned by {fmtCount(p.returned)} of {count(searches, "pattern search", "pattern searches")}</span>
        </span>
      </p>
      {n > 0 && (
        <ol className="reuse__list">
          {p.matches.map((m) => <Use key={m.event.id} to={to} m={m} />)}
        </ol>
      )}
      {p.returned === 0 && <p className="reuse__why muted">{notReturned(p.case)}</p>}
      {p.decoys && <DecoyNote d={p.decoys} />}
    </div>
  );
}

const notReturned = (k: Case) =>
  k.keys.some((key) => key === "browser" || key === "payees" || key === "sequence")
    ? "No pattern search returned it."
    : "No search looks for it: the agents find a pattern by its browser, its payees or its sequence, and this one has none of them.";

function Use({ to, m }: { to: To; m: PatternUse }) {
  return (
    <li className="use">
      <span className="num muted">{fmtTime(m.event.ts)}</span>
      <a className="link mono" href={to({ name: "account", accountId: m.event.accountId })}>{m.event.accountId}</a>
      <span>{kindLabel(m.event)}</span>
      {m.decision && (
        <a className="use__decision" href={to({ name: "decision", eventId: m.event.id })}>
          <span className="sr-only">Open the decision: </span>
          <Mark kind={m.decision.action} risk={m.decision.risk} />
        </a>
      )}
    </li>
  );
}

function DecoyNote({ d }: { d: Decoys }) {
  return (
    <p className="story__truth reuse__truth">
      <span className="caps">Ground truth</span> {count(d.logins, "customer login")} on {count(d.accounts, "account")} used the same rare browser. The pattern
      matched {d.matched === 0 ? "none of them" : fmtCount(d.matched)}.
    </p>
  );
}

function Rejected({ to, rejected }: Ctx & { rejected: Case[] }) {
  return (
    <section className="page-section" aria-labelledby="rejected">
      <SectionHead id="rejected" n="4.4" title="Rejected" note={count(rejected.length, "draft")} />
      {rejected.length === 0 ? (
        <p className="card card--dashed empty muted">No draft was rejected.</p>
      ) : (
        <ol className="entries">
          {rejected.map((k) => (
            <li key={k.accountId} className="entries__row">
              <a className="link mono" href={to({ name: "account", accountId: k.accountId })}>{k.accountId}</a>
              <span>{k.title}</span>
              <span className="muted">{k.review?.reason ?? "no reason given"}</span>
              <span className="muted num">{approver(k)}{k.review ? ` · ${fmtTime(k.review.at)}` : ""}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** L7: the rules that had a signal on a reported loss, and the passed code that undid each boost. */
function Boosts({ to, boosts }: Ctx & { boosts: BoostedRule[] }) {
  return (
    <section className="page-section" aria-labelledby="boosts">
      <SectionHead id="boosts" n="4.5" title="Boosted after a loss" note={count(boosts.length, "rule")} />
      <p className="boosts__what muted">
        When a customer reports money lost, each rule that had a signal on their account in the hour before scores 0.2 higher, so an event like it is
        likelier to get a code. A boost can't block, and it ends when a customer passes a code that only the boost asked for.
      </p>
      {boosts.length === 0 ? (
        <p className="card card--dashed empty muted">No rule was boosted in this run.</p>
      ) : (
        <ol className="entries">
          {boosts.map((b) => (
            <li key={`${b.lossId}/${b.ruleId}`} className="entries__row">
              <a className="link mono" href={to({ name: "account", accountId: b.accountId })}>{b.accountId}</a>
              <span className="mono">{b.ruleId}</span>
              <span className="muted">{b.undoneBy ? <>until a customer passed <a className="link mono" href={to({ name: "decision", eventId: b.undoneBy })}>{b.undoneBy}</a></> : "still on when the run ended"}</span>
              <span className="muted num">{fmtTime(b.at)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function NoLearning({ runs }: { runs: RunSummary[] }) {
  const learning = runs.find((r) => r.learning && r.status === "ok");
  return (
    <div className="card card--dashed empty">
      <h2 className="h3">This run doesn't learn</h2>
      <p className="muted">Patterns come from a learning run, where each closed case becomes a draft to approve.</p>
      {learning ? (
        <PillLink href={href({ runId: learning.runId, page: { name: "patterns" } })} ghost>Open a learning run's patterns</PillLink>
      ) : (
        <p className="muted">Make one, for free: <code>npm run replay -- --seed 42 --meko dry</code></p>
      )}
    </div>
  );
}
