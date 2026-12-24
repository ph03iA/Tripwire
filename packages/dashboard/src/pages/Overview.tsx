import { useMemo } from "react";
import type { Decision, RunSummary } from "../engine";
import { AsciiField } from "../figures/AsciiField";
import { ChainsFigure } from "../figures/ChainsFigure";
import { FlowFigure } from "../figures/FlowFigure";
import { Marquee } from "../figures/Marquee";
import { RepeatFigure } from "../figures/RepeatFigure";
import { fmtCount } from "../model/format";
import { featuredDecision, runFacts } from "../model/overview";
import { repeatStories, type RepeatStory } from "../model/repeat";
import type { RunIndex } from "../model/run";
import { href } from "../route";
import { FigLabel, PillLink } from "../ui/marks";
import { MotionToggle, useTitle } from "../ui/motion";

const LEGEND: [string, string][] = [["o", "login"], ["x", "failed login"], ["$", "payment"], ["#", "account change"], ["%", "password reset"], ["@", "support"]];

/** The homepage (U10): the run as a field of glyphs, its numbers, and how Tripwire stopped each attack. */
export function Overview({ run, runs }: { run: RunIndex; runs: RunSummary[] }) {
  useTitle("Tripwire");
  const story = useMemo(() => repeatStories(run)[0], [run]);
  const featured = useMemo(() => featuredDecision(run, story), [run, story]);
  const facts = useMemo(() => runFacts(run), [run]);
  return (
    <>
      <Hero run={run} story={story} featured={featured} />
      <Marquee label="This run in numbers" items={facts} />
      <section className="section" aria-labelledby="fig-1">
        <div className="wrap">
        <div className="section__head">
          <FigLabel n="1">How Tripwire decides</FigLabel>
          <h2 id="fig-1" className="h2">Four agents.<br /><span className="muted">One memory.</span></h2>
          <p className="lede">
            Each agent scores what it sees. A score of 0.4 or more is shared as a risk signal, through Meko, with every other agent. The decision agent
            combines the signals on the account, its devices and its payees from the last 72 hours, and the policy turns that risk into an answer.
          </p>
        </div>
        <FlowFigure run={run} featured={featured} />
        </div>
      </section>
      <section className="section" aria-labelledby="fig-2">
        <div className="wrap">
        <div className="section__head">
          <FigLabel n="2">The attacks</FigLabel>
          <h2 id="fig-2" className="h2">Every attack,<br /><span className="muted">phase by phase.</span></h2>
          <p className="lede">
            Each row is one planted attack, from the first probe to the takeover payment. The mark on the line is the decision that stopped it; after a stop,
            the attacker's later steps on the account were refused. <strong>Ground truth:</strong> the chains and phases come from the generator's labels,
            which the agents never see.
          </p>
        </div>
        <ChainsFigure run={run} runs={runs} />
        </div>
      </section>
      <section className="section" aria-labelledby="fig-3">
        <div className="wrap">
        <div className="section__head">
          <FigLabel n="3">The repeat attacker</FigLabel>
          <h2 id="fig-3" className="h2">Stopped once.<br /><span className="muted">Remembered after.</span></h2>
          <p className="lede">
            When a chain is stopped, Tripwire writes up the case as a draft pattern. A failed code or a reported loss confirms it, or a person approves it,
            and only then is it saved as a Meko memory. When the attacker comes back on another account, the device agent knows them at the login.
          </p>
        </div>
        <RepeatFigure run={run} runs={runs} story={story} />
        </div>
      </section>
    </>
  );
}

function Hero({ run, story, featured }: { run: RunIndex; story?: RepeatStory; featured?: Decision }) {
  const runId = run.record.runId;
  const days = Math.max(1, Math.round((run.end - run.start) / 86_400_000));
  const second = story?.match.decision ?? featured;
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="hero__field">
        <AsciiField run={run} />
      </div>
      <div className="hero__inner wrap">
        <FigLabel n="0.1">
          The run as a field · {fmtCount(run.events.length)} events · {fmtCount(run.account.size)} accounts · {days} days
        </FigLabel>
        {run.record.meko === "off" && <p className="hero__note caps">Meko is off in this run: the baseline, each agent alone</p>}
        <h1 id="hero-title" className="display hero__title">
          <span>Remember</span>
          <span className="hero__indent">the attacker.</span>
        </h1>
        <div className="hero__row">
          <p className="lede">
            Four agents watch logins, devices, payments and the support desk. They share every risk signal through <strong>Meko memory</strong>, so a takeover
            is stopped before the money moves, and a pattern learned from one attack stops the next one at the login.
          </p>
          <div className="hero__side">
            <p className="hero__sub">Stop them <span>sooner.</span></p>
            <div className="pills">
              <PillLink href={href({ runId, page: { name: "feed" } })}>Watch the live feed</PillLink>
              {second && (
                <PillLink href={href({ runId, page: { name: "decision", eventId: second.eventId } })} ghost>
                  {story ? "See the repeat attacker stopped" : "Take a decision apart"}
                </PillLink>
              )}
            </div>
          </div>
        </div>
        <div className="hero__foot">
          <ul className="legend caps" aria-label="What the field shows: one glyph per event, time across, accounts down">
            {LEGEND.map(([glyph, word]) => (
              <li key={word}><span className="legend__glyph" aria-hidden="true">{glyph}</span> {word}</li>
            ))}
            <li><span className="legend__glyph legend__glyph--stop" aria-hidden="true">X</span> where a chain was stopped</li>
          </ul>
          <MotionToggle />
        </div>
      </div>
    </section>
  );
}
