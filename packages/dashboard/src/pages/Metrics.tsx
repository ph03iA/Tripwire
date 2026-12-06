import { useMemo, type CSSProperties, type ReactNode } from "react";
import { loadRun, useLoad } from "../data";
import type { Metrics as Scores, RunRecord, RunSummary } from "../engine";
import { stopOf } from "../figures/ChainsFigure";
import { SCENARIO_NAME, type Chain, type StepState } from "../model/chains";
import { count, fmtCount, runLabel } from "../model/format";
import { chainDiff, chainPairs, COSTS, difference, latency, MEASURES, mekoUse, pairOf, sidesOf, TOTALS, type ChainPair, type Measure, type Sides } from "../model/metrics";
import { indexRun, type RunIndex } from "../model/run";
import { href } from "../route";
import { FigLabel, Mark, markClass, SectionHead, Shape, type MarkKind } from "../ui/marks";
import { useTitle } from "../ui/motion";
import { Loading, Notice } from "../ui/status";

type Side = "on" | "off";
const SIDES: Side[] = ["on", "off"];
const SIDE: Record<Side, string> = { on: "Meko on", off: "Meko off" };

/** U5 (S5): the same stream with Meko and without: PRD §8's measures, each chain, and what Meko did. */
export function Metrics({ run, runs }: { run: RunIndex; runs: RunSummary[] }) {
  useTitle("Metrics");
  const pair = useMemo(() => pairOf(run.record, runs), [run, runs]);
  const other = useLoad(pair?.runId, loadRun);
  const otherRun = useMemo(() => other.data && indexRun(other.data), [other.data]);
  if (!run.record.metrics) return <Notice title="This run didn't finish">A run is scored when it ends, so this one has no metrics.</Notice>;
  if (other.error) return <Notice title="The run to compare with didn't load">{other.error.message}</Notice>;
  if (pair && !otherRun) return <Loading what="the run to compare with" />;
  const sides = sidesOf(run, otherRun);
  return (
    <div className="page wrap metrics-page">
      <Head run={run} sides={sides} />
      {!pair && <NoPair record={run.record} />}
      <SideBySide sides={sides} />
      <ChainsCompared sides={sides} />
      {sides.on && <MekoDid on={sides.on} sides={sides} />}
      <p className="metrics-method muted">
        <span className="caps">Method</span> The rules and thresholds were tuned on seed 42. PRD §8's evaluation reports the held-out seeds 101 to 105, one
        run with Meko and one without on each.
      </p>
    </div>
  );
}

function Head({ run, sides }: { run: RunIndex; sides: Sides }) {
  const r = run.record;
  const agents = r.agents === "llm" ? "AI agents" : "rules";
  const said = (side?: RunIndex) => (side ? `, ${side.record.metrics?.prevented} of ${r.metrics?.chains.length}.` : ": not run yet.");
  return (
    <header className="page-head">
      <FigLabel n="5.1">{`Metrics · seed ${r.seed} · ${agents}`}</FigLabel>
      <h1 className="h1">With memory{said(sides.on)}<br /><span className="muted">Alone{said(sides.off)}</span></h1>
      <div className="page-head__row">
        <p className="lede">
          The same stream, seed {r.seed}, and the same {agents}: the four agents sharing what they see through <strong>Meko memory</strong>, against each
          agent alone. Every number is scored against the generator's labels, which the agents never see.
        </p>
        <ul className="versus" aria-label="The two runs">
          {SIDES.map((side) => (
            <li key={side} className={`versus__item versus--${side}`}>
              <span className="caps versus__side"><span className="swatch" aria-hidden="true" />{SIDE[side]}</span>
              <RunLink record={sides[side]?.record} />
            </li>
          ))}
        </ul>
      </div>
    </header>
  );
}

function RunLink({ record: r }: { record?: RunRecord }) {
  if (!r) return <span className="muted">not run yet</span>;
  return <a className="link mono versus__run" href={href({ runId: r.runId, page: { name: "overview" } })}>{runLabel({ ...r, learning: Boolean(r.learning) })}</a>;
}

/** No run of the same seed and agents on the other side of Meko: what's missing, and the command that makes it. */
function NoPair({ record: r }: { record: RunRecord }) {
  const llm = r.agents === "llm";
  const command = `npm run replay -- --seed ${r.seed} --meko ${r.meko === "off" ? "dry" : "off"}${llm ? " --agents llm" : ""}`;
  return (
    <div className="card card--dashed empty metrics-missing">
      <h2 className="h3">No run {r.meko === "off" ? "with" : "without"} Meko to compare with</h2>
      <p className="muted">
        A comparison needs the same seed and the same agents ({llm ? "the AI agents" : "rules"}) on both sides. This makes the missing run:
      </p>
      <code className="metrics-missing__command">{command}</code>
      <p className="muted">{llm ? "It spends free-tier Groq and Gemini quota, and no Meko quota." : "It's free: no Meko quota, and no model."}</p>
    </div>
  );
}

function SideBySide({ sides }: { sides: Sides }) {
  const [on, off] = [sides.on?.record.metrics, sides.off?.record.metrics];
  return (
    <section className="page-section" aria-labelledby="side-by-side">
      <SectionHead id="side-by-side" n="5.2" title="Side by side" note="PRD §8's measures, scored against the labels" />
      <ol className="measures">
        {MEASURES.map((x) => <Compared key={x.label} x={x} on={on} off={off} />)}
      </ol>
      <p className="caps muted metrics-sub">What it cost customers</p>
      <ol className="measures">
        {COSTS.map((x) => <Compared key={x.label} x={x} on={on} off={off} />)}
      </ol>
      <Totals on={on} off={off} />
    </section>
  );
}

function Compared({ x, on, off }: { x: Measure; on?: Scores; off?: Scores }) {
  return (
    <li className="measure">
      <div className="measure__head">
        <h3 className="measure__label">{x.label}</h3>
        <p className="measure__note muted">{x.note}</p>
      </div>
      <p className="measure__diff">{on && off && <>{difference(x, on, off)} <span className="muted">with Meko</span></>}</p>
      <div className="measure__bars">
        {SIDES.map((side) => <Bar key={side} side={side} x={x} m={side === "on" ? on : off} />)}
      </div>
    </li>
  );
}

const shareOf = (x: Measure, m: Scores) => Math.min(1, x.value(m) / (x.of(m) || 1));
const target = (x: Measure, share: number) => (x.limit === undefined ? "" : ` · ${share > x.limit ? "over" : "within"} the target`);

function Bar({ side, x, m }: { side: Side; x: Measure; m?: Scores }) {
  const share = m ? shareOf(x, m) : 0;
  return (
    <div className={`bar versus--${side}`}>
      <span className="caps bar__side">{SIDE[side]}</span>
      <span className="bar__track" aria-hidden="true">
        <span className="bar__fill" style={{ "--v": share } as CSSProperties} />
      </span>
      <span className="num bar__value">{m ? `${x.show(m)}${target(x, share)}` : "not run yet"}</span>
    </div>
  );
}

function Totals({ on, off }: { on?: Scores; off?: Scores }) {
  const cell = (m: Scores | undefined, value: (m: Scores) => number) => (m ? fmtCount(value(m)) : "–");
  return (
    <table className="totals">
      <caption className="caps muted">Over every legit event, reported beside the rates</caption>
      <thead>
        <tr>
          <th scope="col"><span className="sr-only">Measure</span></th>
          {SIDES.map((side) => <th key={side} scope="col" className="caps">{SIDE[side]}</th>)}
        </tr>
      </thead>
      <tbody>
        {TOTALS.map(([label, value]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className="num">{cell(on, value)}</td>
            <td className="num">{cell(off, value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ChainsCompared({ sides }: { sides: Sides }) {
  const pairs = chainPairs(sides);
  return (
    <section className="page-section" aria-labelledby="chain-by-chain">
      <SectionHead id="chain-by-chain" n="5.3" title="Chain by chain" note={`${count(pairs.length, "attack chain")} · ground truth from the labels`} />
      <p className="lede metrics-lede">
        Each planted attack, phase by phase, on each run. The mark is the decision that stopped it; after a stop, the attacker's later steps were refused.
      </p>
      <ol className="pairs">
        {pairs.map((p) => <PairRow key={p.chainId} p={p} sides={sides} />)}
      </ol>
    </section>
  );
}

function PairRow({ p, sides }: { p: ChainPair; sides: Sides }) {
  const chain = (p.on ?? p.off)!;
  return (
    <li className="pair">
      <div className="pair__meta">
        <p className="caps muted">Chain {p.chainId}</p>
        <h3 className="h3">{SCENARIO_NAME[chain.scenario]}</h3>
        {p.on && p.off && <p className="pair__diff">{chainDiff(p.off.result, p.on.result)}</p>}
      </div>
      <div className="pair__grid" style={{ "--n": chain.steps.length } as CSSProperties}>
        <ol className="phases">
          {chain.steps.map((s) => (
            <li key={s.step}>
              <span className="caps muted">Phase {s.step}</span> {s.label || "spray"}
            </li>
          ))}
        </ol>
        {SIDES.map((side) => <Track key={side} side={side} run={sides[side]} chain={p[side]} />)}
      </div>
    </li>
  );
}

type Stop = ReturnType<typeof stopOf>;

function Track({ side, run, chain }: { side: Side; run?: RunIndex; chain?: Chain }) {
  const stop = run && chain?.result.prevented ? stopOf(run, chain) : undefined;
  return (
    <>
      <span className={`caps pair__side versus--${side}`}><span className="swatch" aria-hidden="true" />{SIDE[side]}</span>
      {chain ? (
        <>
          <ol className="mini" aria-hidden="true">
            {chain.steps.map((s) => <MiniStep key={s.step} state={s.state} kind={s.state === "stopped" ? stop?.kind : undefined} />)}
          </ol>
          <Verdict chain={chain} stop={stop} />
        </>
      ) : (
        <span className="pair__none muted">not run yet</span>
      )}
    </>
  );
}

/** Where the chain ended on this side, in words: the stop's mark, linked to its decision, or TAKEN. */
function Verdict({ chain, stop }: { chain: Chain; stop?: Stop }) {
  const of = chain.steps.length;
  if (!stop) {
    return (
      <p className="pair__verdict">
        <span className="mark mark--block">TAKEN</span>
        <span className="muted">taken at phase {chain.result.takeoverPhase} of {of}</span>
      </p>
    );
  }
  return (
    <p className="pair__verdict">
      <a className="pair__stop" href={stop.href}>
        <span className="sr-only">{stop.page.name === "decision" ? "Open the decision: " : "Open the account: "}</span>
        <Mark kind={stop.kind} risk={stop.risk} />
      </a>
      <span className="muted">stopped at phase {chain.result.stoppedAt} of {of}</span>
    </p>
  );
}

function MiniStep({ state, kind }: { state: StepState; kind?: MarkKind }) {
  return (
    <li className={`mini__step mini__step--${state}`}>
      <span className={`mini__node${kind ? ` mark--${markClass(kind)}` : ""}`}>{kind ? <Shape kind={kind} /> : <span className="mini__dot" />}</span>
    </li>
  );
}

const ms = (n?: number) => (n === undefined ? "–" : `${fmtCount(n)} ms`);
const auditLine = (a: RunRecord["audit"]) => {
  if (!a) return "no memory audit";
  return a.passed ? `the R8 audit kept ${fmtCount(a.kept)} and deleted ${count(a.deleted, "other memory", "other memories")}` : `the R8 audit failed: ${a.error}`;
};

/** What went through Meko on the run with it (PRD §8, "Also reported"), and what a decision took on each side. */
function MekoDid({ on, sides }: { on: RunIndex; sides: Sides }) {
  const u = mekoUse(on);
  const live = on.record.meko === "on";
  return (
    <section className="page-section" aria-labelledby="meko-did">
      <SectionHead id="meko-did" n="5.4" title="What Meko did" note={live ? "live Meko: counted against the plan's quota" : "in process: no quota"} />
      <dl className="did">
        <Did label="Saved as memories" n={fmtCount(u.memories)}>
          of {count(u.shared, "signal")} shared · {auditLine(u.audit)}
        </Did>
        <Did label="Searches" n={fmtCount(u.searches)}>
          {fmtCount(u.searches - u.knowledge)} of the memories · {fmtCount(u.knowledge)} of the policy and playbooks
        </Did>
        <Did label="Per decision" n={u.perDecision.searches.toFixed(1)}>
          searches · {u.perDecision.returned.toFixed(1)} memories returned · {u.perDecision.used.toFixed(1)} used
        </Did>
        {on.record.learning && (
          <Did label="Learned patterns" n={fmtCount(u.patterns)}>
            approved · {count(u.matched, "login")} matched ·{" "}
            <a className="link" href={href({ runId: on.record.runId, page: { name: "patterns" } })}>see the patterns</a>
          </Did>
        )}
        <Did label="Meko calls" n={fmtCount(u.calls.reduce((n, [, c]) => n + c, 0))}>
          <ul className="did__calls">
            {u.calls.map(([tool, n]) => (
              <li key={tool}><span className="mono">{tool}</span> <span className="num">{fmtCount(n)}</span></li>
            ))}
          </ul>
        </Did>
        <Latency sides={sides} />
      </dl>
    </section>
  );
}

function Did({ label, n, children }: { label: string; n: string; children: ReactNode }) {
  return (
    <div className="did__item card">
      <dt className="caps muted">{label}</dt>
      <dd className="did__n num">{n}</dd>
      <dd className="did__text">{children}</dd>
    </div>
  );
}

function Latency({ sides }: { sides: Sides }) {
  const llm = sides.on?.record.agents === "llm";
  return (
    <div className="did__item card">
      <dt className="caps muted">Decision time · p50 / p95</dt>
      <dd className="did__text">
        <ul className="did__latency">
          {SIDES.map((side) => {
            const run = sides[side];
            const l = run && latency(run);
            return (
              <li key={side} className={`versus--${side}`}>
                <span className="caps"><span className="swatch" aria-hidden="true" />{SIDE[side]}</span>
                <span className="num">{l ? `${ms(l.p50)} / ${ms(l.p95)}` : "not run yet"}</span>
              </li>
            );
          })}
        </ul>
        <p className="muted">
          Wall time per decision, its Meko searches included.
          {llm && " With the AI agents, a decision's search runs earlier, with the models' review, so this is mostly the decision model's time."}
        </p>
      </dd>
    </div>
  );
}
