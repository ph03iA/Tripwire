import type { Anatomy, UsedSignal } from "../model/anatomy";
import { fmtRisk } from "../model/format";
import { BLOCK_AT, STEP_UP_AT } from "../model/overview";

const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const tone = (s: UsedSignal, i: number) => (s.type === "pattern_match" ? "meko" : String(Math.min(i, 3)));

/**
 * How the risk adds up (C2): the noisy-OR of the strongest signal of each type, strongest first. Each signal takes its
 * score's share of what the ones before it left, so the segments run end to end from 0 to the rules' risk.
 */
export function RiskBar({ a }: { a: Anatomy }) {
  const model = a.modelDecided ? a.decision.risk : undefined;
  return (
    <figure className="riskbar">
      <div className="riskbar__track" role="img" aria-label={summary(a)}>
        {a.used.map((s, i) => (
          <span key={s.key} className={`riskbar__seg riskbar__tone--${tone(s, i)}`} style={{ left: pct(s.from), width: pct(s.to - s.from) }} />
        ))}
        <Line at={STEP_UP_AT} label="STEP-UP" kind="stepup" />
        <Line at={BLOCK_AT} label="BLOCK" kind="block" />
        {a.used.length > 0 && <span className="riskbar__end num" style={{ left: pct(a.combined) }}>{fmtRisk(a.combined)}</span>}
        {model !== undefined && <span className="riskbar__model" style={{ left: pct(model) }} />}
      </div>
      {a.used.length > 0 && (
        <ol className="riskbar__legend">
          {a.used.map((s, i) => (
            <li key={s.key}>
              <span className={`riskbar__swatch riskbar__tone--${tone(s, i)}`} aria-hidden="true" />
              <span className="mono">{s.ruleId}</span>
              <span className="muted">scores {fmtRisk(s.score)}, adds</span>
              <b className="num">+{fmtRisk(s.to - s.from)}</b>
            </li>
          ))}
        </ol>
      )}
      <p className="riskbar__formula mono">{formula(a)}</p>
      {model !== undefined && (
        <p className="riskbar__note">
          <span className="riskbar__tick" aria-hidden="true" />
          The model put the risk at <b className="num">{fmtRisk(model)}</b>, where the rules' signals add up to <b className="num">{fmtRisk(a.combined)}</b>.
        </p>
      )}
    </figure>
  );
}

function Line({ at, label, kind }: { at: number; label: string; kind: string }) {
  return (
    <span className={`riskbar__line riskbar__line--${kind}`} style={{ left: pct(at) }}>
      <span className="caps">{label} {fmtRisk(at)}</span>
    </span>
  );
}

function formula(a: Anatomy): string {
  if (a.used.length === 0) return "No signal on the account, its device, IP or payee in the last 72 hours: risk 0.00";
  if (a.used.length === 1) return `One signal: the risk is its score, ${fmtRisk(a.combined)}`;
  return `1 − ${a.used.map((s) => `(1 − ${fmtRisk(s.score)})`).join(" × ")} = ${fmtRisk(a.combined)}`;
}

function summary(a: Anatomy): string {
  const parts = a.used.map((s) => `${s.ruleId} adds ${fmtRisk(s.to - s.from)}`).join(", ");
  return `Risk ${fmtRisk(a.combined)}${parts ? `: ${parts}` : ""}. STEP-UP from ${fmtRisk(STEP_UP_AT)}, BLOCK from ${fmtRisk(BLOCK_AT)}.`;
}
