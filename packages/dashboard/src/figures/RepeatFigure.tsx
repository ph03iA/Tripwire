import type { ReactNode } from "react";
import type { Case, RunSummary } from "../engine";
import { chains } from "../model/chains";
import { fmtTime } from "../model/format";
import type { RepeatStory } from "../model/repeat";
import type { RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { Mark, PillLink } from "../ui/marks";

const DAY = 86_400_000;
const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The case's indicators as the approver reads them (learning/analyst.ts factLines), shortened to chips.
const INDICATOR: Record<Case["keys"][number], (k: Case) => string> = {
  browser: (k) => `rare browser · ${pct(k.indicators.browser?.share ?? 0)} of devices`,
  spray: (k) => `spray · ${k.indicators.spray?.failedLogins} failed logins on ${k.indicators.spray?.accounts} accounts`,
  newDevice: () => "new device",
  payees: (k) => `${k.indicators.payees.length} payee${k.indicators.payees.length === 1 ? "" : "s"}`,
  sequence: (k) => k.indicators.sequence.join(" → "),
};

type BeatProps = { run: RunIndex; story: RepeatStory; to: (page: Page) => string };

/** FIG 3 (A6): s1's case is written up, a person approves it, and the pattern stops the attacker's return at the login. */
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
        <Blocked {...p} />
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
        {k.keys.map((key) => <li key={key} className="chip">{INDICATOR[key](k)}</li>)}
      </ul>
    </Beat>
  );
}

function Approved({ story: { source: k, memoryId } }: BeatProps) {
  return (
    <Beat n={3} title="Approved" when={k.review?.at}>
      <p>{sentence(k.review?.by ?? "a person")} approves the draft. Only then is it saved, as a memory.</p>
      <span className="chip chip--meko">{memoryId}</span>
    </Beat>
  );
}

function Recalled({ story: { source: k, match }, to }: BeatProps) {
  const days = k.review && Math.floor((Date.parse(match.event.ts) - Date.parse(k.review.at)) / DAY);
  return (
    <Beat n={4} title="Recalled" when={match.event.ts}>
      <p>{days === undefined ? "Later" : `${days} day${days === 1 ? "" : "s"} later`}, a login on <a className="link mono" href={to({ name: "account", accountId: match.event.accountId })}>{match.event.accountId}</a> matches it.</p>
      <p className="beat__quote mono">{match.signal.evidence}</p>
    </Beat>
  );
}

function Blocked({ run, story: { match }, to }: BeatProps) {
  const chain = chains(run).find((c) => c.stopEventId === match.event.id);
  const decision = to({ name: "decision", eventId: match.event.id });
  return (
    <Beat n={5} title="Blocked" when={match.event.ts} last>
      {match.decision && <a className="beat__mark" href={decision}><Mark kind={match.decision.action} risk={match.decision.risk} /></a>}
      <p>{chain?.result.prevented ? `Chain ${chain.chainId} stops at phase ${chain.result.stoppedAt} of ${chain.result.takeoverPhase}, at the login.` : "At the login."}</p>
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
    return <p className="card card--dashed empty">No approved pattern matched a later login in this run.</p>;
  }
  const learning = runs.find((r) => r.learning && r.status === "ok");
  return (
    <div className="card card--dashed empty">
      <h3 className="h3">This run doesn't learn</h3>
      <p className="muted">FIG 3 needs a learning run, where each closed case becomes a draft pattern for a person to approve.</p>
      {learning ? (
        <PillLink href={href({ runId: learning.runId, page: { name: "overview" } })} ghost>Open a learning run</PillLink>
      ) : (
        <p className="muted">Make one, for free: <code>npm run replay -- --seed 42 --meko dry</code></p>
      )}
    </div>
  );
}
