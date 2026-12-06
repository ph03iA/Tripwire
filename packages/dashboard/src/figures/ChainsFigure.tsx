import type { CSSProperties } from "react";
import type { ChainResult, RunSummary } from "../engine";
import { chains, SCENARIO_NAME, type Chain, type ChainStep, type StepState } from "../model/chains";
import { fmtInr } from "../model/format";
import { offBaseline } from "../model/metrics";
import type { RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { Mark, markClass, Shape, type MarkKind } from "../ui/marks";

const STATE_WORD: Record<StepState, string> = { through: "went through", stopped: "stopped here", refused: "refused", taken: "taken over" };

/** FIG 2: every planted attack chain, phase by phase (ground truth), with the decision that stopped it. */
export function ChainsFigure({ run, runs }: { run: RunIndex; runs: RunSummary[] }) {
  const rows = chains(run);
  const off = offBaseline(run, runs);
  if (rows.length === 0) return <p className="card card--dashed empty">This run has no scored chains: it didn't finish.</p>;
  return (
    <ol className="chains">
      {rows.map((c) => (
        <ChainRow key={c.chainId} run={run} chain={c} off={off?.get(c.chainId)} />
      ))}
    </ol>
  );
}

function ChainRow({ run, chain, off }: { run: RunIndex; chain: Chain; off?: ChainResult }) {
  const to = (page: Page) => href({ runId: run.record.runId, page });
  return (
    <li className={`chain${chain.result.prevented ? "" : " chain--taken"}`}>
      <div className="chain__meta">
        <p className="caps muted">Chain {chain.chainId}</p>
        <h3 className="h3">{SCENARIO_NAME[chain.scenario]}</h3>
        <a className="link mono chain__victim" href={to({ name: "account", accountId: chain.victim })}>{chain.victim}</a>
      </div>
      <ol className="track" style={{ "--n": chain.steps.length } as CSSProperties} aria-label={`Phases of chain ${chain.chainId}`}>
        {chain.steps.map((s) => (
          <Step key={s.step} run={run} chain={chain} step={s} />
        ))}
      </ol>
      <Outcome result={chain.result} off={off} />
    </li>
  );
}

function Step({ run, chain, step }: { run: RunIndex; chain: Chain; step: ChainStep }) {
  const stop = step.state === "stopped" ? stopOf(run, chain) : undefined;
  return (
    <li className={`step step--${step.state}`}>
      <span className={`step__node${stop ? ` mark--${markClass(stop.kind)}` : ""}`} aria-hidden="true">
        {stop ? <Shape kind={stop.kind} /> : <span className="step__dot" />}
      </span>
      <span className="sr-only">{STATE_WORD[step.state]}: </span>
      <span className="step__n caps">Phase {step.step}</span>
      <span className="step__label">{step.label || "spray"}</span>
      {stop && (
        <a className="step__stop" href={stop.href}>
          <span className="sr-only">{stop.page.name === "decision" ? "Open the decision" : "Open the account"}: </span>
          <Mark kind={stop.kind} risk={stop.risk} />
        </a>
      )}
      {step.state === "taken" && <span className="mark mark--block">TAKEN</span>}
      {step.probes > 0 && (
        <span className="step__probes">
          +{step.probes} tries on {step.probeAccounts} accounts
        </span>
      )}
    </li>
  );
}

/** The decision that stopped the chain, linked to its anatomy; a refusal at the door has no decision, so it links to the account. */
export function stopOf(run: RunIndex, chain: Chain) {
  const eventId = chain.stopEventId ?? "";
  const d = run.decision.get(eventId);
  const kind: MarkKind = d ? d.action : "REFUSED";
  const page: Page = d ? { name: "decision", eventId } : { name: "account", accountId: chain.victim };
  return { kind, risk: d?.risk, page, href: href({ runId: run.record.runId, page }) };
}

function Outcome({ result: r, off }: { result: ChainResult; off?: ChainResult }) {
  return (
    <div className="chain__outcome">
      {r.prevented ? (
        <>
          <p className="caps chain__verdict chain__verdict--stopped">Stopped · phase {r.stoppedAt}</p>
          <p className="muted">{early(r.stepsEarly)} · {fmtInr(r.takeoverMinor)} kept</p>
        </>
      ) : (
        <>
          <p className="caps chain__verdict chain__verdict--taken">Taken · phase {r.takeoverPhase}</p>
          <p className="muted">{fmtInr(r.takeoverMinor)} lost</p>
        </>
      )}
      {off && <span className="chip chain__off">Meko off: {off.prevented ? `stopped at phase ${off.stoppedAt}` : "taken"}</span>}
    </div>
  );
}

const early = (n: number | null) => (n ? `${n} phase${n === 1 ? "" : "s"} early` : "at the payment itself");
