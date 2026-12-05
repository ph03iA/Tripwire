import type { ReactNode } from "react";
import type { AccountView, LaneMark, TruthMark } from "../model/account";
import { AGENT_LABEL, fmtRisk } from "../model/format";
import { tickLabel, timeTicks } from "../model/timeline";
import { ShapeAt } from "../ui/marks";

/**
 * U2: one account on one time axis. A lane per agent (a dot per finding, sized by its score, filled when it was shared,
 * violet for a learned pattern), a lane for the decisions and refusals, and the planted attack steps in a band apart:
 * ground truth, which the agents never saw. The event list below says the same in words, so this is an image.
 */
export function Lanes({ view, truth }: { view: AccountView; truth: boolean }) {
  const [lo, hi] = view.domain;
  const x = (t: number) => `${(((t - lo) / (hi - lo)) * 100).toFixed(3)}%`;
  const grid = timeTicks(lo, hi);
  const lines = grid.map((t) => <line key={t} className="lane__grid" x1={x(t)} x2={x(t)} y1="0" y2="100%" />);
  return (
    <figure className="lanes card" role="img" aria-label={summary(view)}>
      {view.lanes.map((lane) => (
        <Row key={lane.agent} label={AGENT_LABEL[lane.agent]}>
          {lines}
          {lane.marks.map((m) => (
            <Dot key={`${m.eventId}/${m.ruleId}`} mark={m} x={x(m.t)} />
          ))}
        </Row>
      ))}
      <Row label="Decision">
        {lines}
        {view.decisions.map((d) => (
          <ShapeAt key={d.eventId} kind={d.action} x={x(d.t)} y="50%" />
        ))}
        {view.refused.map((r) => (
          <ShapeAt key={r.eventId} kind="REFUSED" x={x(r.t)} y="50%" />
        ))}
      </Row>
      {truth && (
        <Row label="Ground truth" className="lane--truth">
          {view.truth.map((m, i) => (
            <g key={m.eventId} className={m.takeover ? "truth-mark truth-mark--takeover" : "truth-mark"}>
              <title>{`${m.chainId} · phase ${m.step}${m.role === "probe" ? " · probe" : ""}${m.takeover ? " · takeover" : ""}`}</title>
              <line x1={x(m.t)} x2={x(m.t)} y1="30%" y2="100%" />
              {startsPhase(view.truth[i - 1], m) && <text x={x(m.t)} y="24%">{m.step}</text>}
            </g>
          ))}
        </Row>
      )}
      <Row label="" className="lane--axis">
        {grid.map((t) => (
          <text key={t} x={x(t)} y="60%">{tickLabel(t)}</text>
        ))}
      </Row>
    </figure>
  );
}

function Row({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`lane ${className}`}>
      <span className="lane__label caps">{label}</span>
      <svg className="lane__svg">{children}</svg>
    </div>
  );
}

function Dot({ mark: m, x }: { mark: LaneMark; x: string }) {
  const kind = m.type === "pattern_match" ? "meko" : m.shared ? "shared" : "quiet";
  return (
    <circle className={`lane__dot lane__dot--${kind}`} cx={x} cy="50%" r={3 + m.score * 5}>
      <title>{`${m.ruleId} ${fmtRisk(m.score)}${m.shared ? ", shared" : ""}: ${m.evidence}`}</title>
    </circle>
  );
}

// A phase's steps can be a minute apart: its number goes on its first one only.
const startsPhase = (prev: TruthMark | undefined, m: TruthMark) => prev?.step !== m.step || prev.chainId !== m.chainId;

function summary(v: AccountView): string {
  const lanes = v.lanes.map((l) => `${AGENT_LABEL[l.agent]} ${l.marks.length} findings`).join(", ");
  return `Timeline of ${v.accountId}: ${lanes}; ${v.decisions.length} decisions, ${v.refused.length} refused.`;
}
