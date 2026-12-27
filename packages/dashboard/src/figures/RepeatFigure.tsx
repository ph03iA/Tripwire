import type { ReactNode } from "react";
import type { RunSummary } from "../engine";
import { chains } from "../model/chains";
import { fmtTime, kindLabel } from "../model/format";
import { approver, INDICATOR, onEvidence } from "../model/patterns";
import type { RepeatStory } from "../model/repeat";
import type { RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { Mark, PillLink } from "../ui/marks";

const DAY = 86_400_000;

type BeatProps = { run: RunIndex; story: RepeatStory; to: (page: Page) => string };

/** FIG 3 (A6): a case is written up and approved, and its pattern stops the attacker's return on another account. */
export function RepeatFigure({ run, runs, story }: { run: RunIndex; runs: RunSummary[]; story?: RepeatStory }) {
  if (!story) return <NoStory run={run} runs={runs} />;
  const p: BeatProps = { run, story, to: (page) => href({ runId: run.record.runId, page }) };
  return (
    <>
      <ol className="story">
        <Stopped {...p} />
        <WrittenUp {...p} />
        <Approved {...p} />
        <Recalled {...p} />
        <StoppedAgain {...p} />
      </ol>
      {story.decoys && <Decoys decoys={story.decoys} />}
    </>
  );
}

function Stopped({ story: { source: k, stop }, to }: BeatProps) {
  return (
    <Beat n={1} title="Stopped" when={k.closedAt}>
      <p>A takeover is stopped on <a className="link mono" href={to({ name: "account", accountId: k.accountId })}>{k.accountId}</a>, and its case closes.</p>
      {stop && <a className="beat__mark" href={to({ name: "decision", eventId: k.closedBy })}><Mark kind={stop.action} risk={stop.risk} /></a>}
    </Beat>
  );
}

function WrittenUp({ story: { source: k } }: BeatProps) {
  return (
    <Beat n={2} title="Written up" when={k.closedAt}>
      <p>{k.title}</p>
      <ul className="beat__chips" aria-label="What the pattern looks for">
        {k.keys.map((key) => <li key={key} className="chip chip--wrap">{INDICATOR[key](k)}</li>)}
      </ul>
    </Beat>
  );
}

function Approved({ story: { source: k, memoryId } }: BeatProps) {
  return (
    <Beat n={3} title="Approved" when={k.review?.at}>
      <p>{approver(k)} approves the draft{onEvidence(k)}. Only then is it saved, as a memory.</p>
      <span className="chip chip--meko chip--wrap">{memoryId}</span>
    </Beat>
  );
}

function Recalled({ story: { source: k, match }, to }: BeatProps) {
  const days = k.review && Math.floor((Date.parse(match.event.ts) - Date.parse(k.review.at)) / DAY);
  return (
    <Beat n={4} title="Recalled" when={match.event.ts}>
      <p>{days === undefined ? "Later" : `${days} day${days === 1 ? "" : "s"} later`}, the {kindLabel(match.event)} on <a className="link mono" href={to({ name: "account", accountId: match.event.accountId })}>{match.event.accountId}</a> matches it.</p>
      <p className="beat__quote mono">{match.signal.evidence}</p>
    </Beat>
  );
}

/** A proven pattern blocks. One on probation asks for a code, which the attacker can't enter, and that proves it (L6). */
function StoppedAgain({ run, story: { match }, to }: BeatProps) {
  const chain = chains(run).find((c) => c.stopEventId === match.event.id);
  const decision = to({ name: "decision", eventId: match.event.id });
  const at = `at the ${kindLabel(match.event)}`;
  return (
    <Beat n={5} title={match.decision?.action === "STEP_UP" ? "Code failed" : "Blocked"} when={match.event.ts} last>
      {match.decision && <a className="beat__mark" href={decision}><Mark kind={match.decision.action} risk={match.decision.risk} /></a>}
      <p>{chain?.result.prevented ? `Chain ${chain.chainId} stops at phase ${chain.result.stoppedAt} of ${chain.result.takeoverPhase}, ${at}.` : `Stopped ${at}.`}</p>
      <a className="beat__open" href={decision}>Take it apart <span aria-hidden="true">↗</span></a>
    </Beat>
  );
}

function Beat({ n, title, when, last, children }: { n: number; title: string; when?: string; last?: boolean; children: ReactNode }) {
  return (
    <li className={`beat card${last ? " beat--last" : ""}`}>
      <p className="beat__head caps">
        <span className="beat__n">0{n}</span>
        <span>{title}</span>
      </p>
      {when && <p className="beat__when num muted">{fmtTime(when)}</p>}
      <div className="beat__body">{children}</div>
    </li>
  );
}

function Decoys({ decoys: d }: { decoys: NonNullable<RepeatStory["decoys"]> }) {
  return (
    <p className="story__truth">
      <span className="caps">Ground truth</span> The agents never saw it: {d.logins} customer logins on {d.accounts} accounts used the same rare browser.
      The pattern matched {d.matched === 0 ? "none of them" : `${d.matched} of them`}.
    </p>
  );
}

/** A run without a recalled pattern: why, and where to see one. */
function NoStory({ run, runs }: { run: RunIndex; runs: RunSummary[] }) {
  if (run.record.learning) {
    return <p className="card card--dashed empty">No approved pattern matched a later event in this run.</p>;
  }
  const learning = runs.find((r) => r.learning && r.status === "ok");
  return (
    <div className="card card--dashed empty">
      <h3 className="h3">This run doesn't learn</h3>
      <p className="muted">FIG 3 needs a learning run, where each closed case becomes a draft pattern to approve.</p>
      {learning ? (
        <PillLink href={href({ runId: learning.runId, page: { name: "overview" } })} ghost>Open a learning run</PillLink>
      ) : (
        <p className="muted">Make one, for free: <code>npm run replay -- --seed 42 --meko dry</code></p>
      )}
    </div>
  );
}
