import { useRef, type CSSProperties, type ReactNode } from "react";
import type { AgentName, Decision } from "../engine";
import { decisionAnatomy } from "../model/anatomy";
import { AGENT_LABEL, fmtCount, fmtRisk, fmtTime } from "../model/format";
import { actionCounts, agentStats, BLOCK_AT, mekoStats, STEP_UP_AT, type AgentStat } from "../model/overview";
import type { RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { Mark } from "../ui/marks";
import { useStill } from "../ui/motion";
import { useWires, type WirePath } from "../ui/wires";

const EDGES = [["login", "meko"], ["device", "meko"], ["txn", "meko"], ["support", "meko"], ["meko", "decide"], ["decide", "report"]] as const;
const TONE: Record<string, string> = { meko: "violet", decide: "text" };

// What each agent's rules look for (agents/*.ts), in a line.
const WATCHES: Record<AgentName, string> = {
  login: "Failure bursts, impossible travel, a login right after a support reset.",
  device: "New and shared devices, rare browsers, and learned attack patterns.",
  txn: "Card testing, cash-outs, large payments to new payees and banks.",
  support: "Weak verification, callers far from home, sensitive changes.",
};

/** FIG 1: the agents' signals flow through Meko into the decision agent, and out as a decision. Wires are measured from the layout. */
export function FlowFigure({ run, featured }: { run: RunIndex; featured?: Decision }) {
  const box = useRef<HTMLDivElement>(null);
  const { paths, w, h } = useWires(box, EDGES);
  const still = useStill();
  const off = run.record.meko === "off";
  return (
    <div className="flow" ref={box}>
      <svg className="flow__wires" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        {paths.map((p, i) => (
          <Wire key={p.id} path={p} i={i} live={!off || p.from === "decide"} still={still} />
        ))}
      </svg>
      <div className="flow__agents">
        {agentStats(run).map((s, i) => (
          <AgentCard key={s.agent} stat={s} n={i + 1} />
        ))}
      </div>
      <MekoNode run={run} />
      <DecideCard run={run} />
      {featured && <ReportCard run={run} decision={featured} />}
    </div>
  );
}

function Wire({ path, i, live, still }: { path: WirePath; i: number; live: boolean; still: boolean }) {
  return (
    <g className={`wire wire--${TONE[path.from] ?? "lime"}${live ? "" : " wire--off"}`}>
      <path d={path.d} />
      {live && !still && (
        <circle r="2.6" className="packet">
          <animateMotion dur="3.2s" repeatCount="indefinite" begin={`-${(i * 0.53).toFixed(2)}s`} path={path.d} />
        </circle>
      )}
    </g>
  );
}

function AgentCard({ stat, n }: { stat: AgentStat; n: number }) {
  return (
    <article className="card agent" data-node={stat.agent}>
      <p className="agent__top">
        <span className="caps muted">Agent 0{n}</span>
        <span className="agent__count">
          <span className="num">{fmtCount(stat.shared)}</span> <span className="caps muted">shared</span>
        </span>
      </p>
      <h3 className="h3">{AGENT_LABEL[stat.agent]}</h3>
      <p className="agent__note">{WATCHES[stat.agent]}</p>
      {stat.rules.length > 0 && (
        <ul className="agent__rules" aria-label="Busiest rules">
          {stat.rules.slice(0, 2).map((r) => (
            <li key={r.ruleId} className="chip">
              {r.ruleId.slice(r.ruleId.indexOf(".") + 1)} <b>×{r.n}</b>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function MekoNode({ run }: { run: RunIndex }) {
  const off = run.record.meko === "off";
  const s = mekoStats(run);
  return (
    <div className={`core${off ? " core--off" : ""}`} data-node="meko">
      <p className="caps core__kicker">Shared memory</p>
      <p className="core__name">Meko</p>
      {off ? (
        <p className="core__off">Off in this run: each decision sees only its own agent's signals. No knowledge base, no learned patterns.</p>
      ) : (
        <dl className="core__stats">
          <Stat label="memories" value={s.memories} />
          <Stat label="searches" value={s.searches} />
          {run.record.cases && <Stat label="patterns" value={s.patterns} />}
        </dl>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="caps">{label}</dt>
      <dd className="num">{fmtCount(value)}</dd>
    </div>
  );
}

function DecideCard({ run }: { run: RunIndex }) {
  const counts = actionCounts(run);
  const rows: [Decision["action"], string][] = [["BLOCK", `≥ ${BLOCK_AT.toFixed(2)}`], ["STEP_UP", `≥ ${STEP_UP_AT.toFixed(2)}`], ["ALLOW", "below"]];
  return (
    <article className="card decide" data-node="decide">
      <p className="caps muted">Decision agent</p>
      <h3 className="h3">One risk, three answers</h3>
      <p className="decide__formula">
        risk = 1 − Π(1 − score<sub>i</sub>)
      </p>
      <table className="decide__rules">
        <caption className="sr-only">Policy lines, and how many decisions of each this run made</caption>
        <tbody>
          {rows.map(([action, line]) => (
            <tr key={action}>
              <th scope="row"><Mark kind={action} /></th>
              <td className="num">{line}</td>
              <td className="num muted">{fmtCount(counts[action])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="decide__note">
        {run.record.agents === "llm" ? "A model decides, inside these lines: it can't block on its own signals." : "The strongest signal of each type, combined. The policy draws the lines."}
      </p>
    </article>
  );
}

function ReportCard({ run, decision: d }: { run: RunIndex; decision: Decision }) {
  const anatomy = decisionAnatomy(run, d.eventId);
  const to = (page: Page) => href({ runId: run.record.runId, page });
  return (
    <article className="card report" data-node="report">
      <p className="report__head caps">
        <span>Report</span>
        <span className="muted">{d.eventId}</span>
      </p>
      <dl className="report__fields">
        <Field label="Action"><Mark kind={d.action} /></Field>
        <Field label="Risk"><Meter risk={d.risk} /></Field>
        <Field label="Account"><a className="link mono" href={to({ name: "account", accountId: d.accountId })}>{d.accountId}</a></Field>
        <Field label="Why">
          <span className="mono">{anatomy?.used.map((s) => `${s.ruleId} ${fmtRisk(s.score)}`).join(" + ") || "no signal"}</span>
        </Field>
        {anatomy?.pattern && (
          <Field label="Pattern">
            <span className="chip chip--meko">{anatomy.pattern.memoryId}</span> from {anatomy.pattern.case.accountId}'s case
          </Field>
        )}
        <Field label="When"><span className="num">{fmtTime(d.ts)}</span></Field>
      </dl>
      <a className="report__open" href={to({ name: "decision", eventId: d.eventId })}>
        Take it apart <span aria-hidden="true">↗</span>
      </a>
    </article>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="report__field">
      <dt className="caps muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The risk on a 0–1 rule, with the policy lines marked. */
function Meter({ risk }: { risk: number }) {
  const style = { "--v": risk, "--at-step": STEP_UP_AT, "--at-block": BLOCK_AT } as CSSProperties;
  return (
    <span className="meter-wrap">
      <span className="meter" style={style} aria-hidden="true">
        <span className="meter__fill" />
      </span>
      <span className="num">{fmtRisk(risk)}</span>
    </span>
  );
}
