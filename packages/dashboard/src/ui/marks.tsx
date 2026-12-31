import type { CSSProperties, ReactNode } from "react";
import type { Action, RunSummary } from "../engine";
import { ACTION_LABEL, fmtRisk, MODE_LABEL } from "../model/format";
import { BLOCK_AT, STEP_UP_AT } from "../model/overview";

export type MarkKind = Action | "REFUSED";

const SHAPES: Record<MarkKind, ReactNode> = {
  ALLOW: <circle cx="5" cy="5" r="3.3" fill="currentColor" />,
  STEP_UP: <path d="M5 .6 9.4 5 5 9.4.6 5z" fill="currentColor" />,
  BLOCK: (
    <>
      <rect x="0.9" y="0.9" width="8.2" height="8.2" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M3.2 3.2l3.6 3.6M6.8 3.2 3.2 6.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  REFUSED: (
    <>
      <circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2.3 7.7 7.7 2.3" stroke="currentColor" strokeWidth="1.5" />
    </>
  ),
};
const CLASS: Record<MarkKind, string> = { ALLOW: "allow", STEP_UP: "stepup", BLOCK: "block", REFUSED: "refused" };
const WORD: Record<MarkKind, string> = { ...ACTION_LABEL, REFUSED: "REFUSED" };

/** A risk mark is a shape and a word as well as a color (PRD §9): ● ALLOW, ◆ STEP-UP, ⊠ BLOCK, ⊘ REFUSED. */
export function Shape({ kind }: { kind: MarkKind }) {
  return (
    <svg className="shape" viewBox="0 0 10 10" aria-hidden="true">
      {SHAPES[kind]}
    </svg>
  );
}

export function Mark({ kind, risk }: { kind: MarkKind; risk?: number }) {
  return (
    <span className={`mark mark--${CLASS[kind]}`}>
      <Shape kind={kind} />
      {WORD[kind]}
      {risk !== undefined && <span className="mark__risk">{fmtRisk(risk)}</span>}
    </span>
  );
}

export const markClass = (kind: MarkKind) => CLASS[kind];

/** A mark's shape inside an SVG, centred on (x, y), which may be percentages of the SVG's size. */
export function ShapeAt({ kind, x, y, size = 12 }: { kind: MarkKind; x: string; y: string; size?: number }) {
  return (
    <svg x={x} y={y} width="1" height="1" overflow="visible" className={`mark--${CLASS[kind]}`}>
      <g transform={`translate(${-size / 2} ${-size / 2}) scale(${size / 10})`}>{SHAPES[kind]}</g>
    </svg>
  );
}

/** The risk on a 0–1 rule, with the policy lines marked. */
export function Meter({ risk }: { risk: number }) {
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

export function ModeBadge({ mode }: { mode: RunSummary["meko"] }) {
  return <span className={`badge badge--${mode}`}>{MODE_LABEL[mode]}</span>;
}

export function FigLabel({ n, children }: { n: string; children: ReactNode }) {
  return (
    <p className="fig">
      <span className="fig__n">FIG {n}</span>
      <span aria-hidden="true">/</span>
      <span>{children}</span>
    </p>
  );
}

/** A section's head on a page of its own: its FIG label and note, then its title. */
export function SectionHead({ id, n, title, note }: { id: string; n: string; title: string; note: string }) {
  return (
    <div className="page-section__head">
      <FigLabel n={n}>{note}</FigLabel>
      <h2 className="h2" id={id}>{title}</h2>
    </div>
  );
}

/** The tripwire: a wire, broken by a diamond. */
export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M3 16h8.5M20.5 16H29" stroke="var(--lime)" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M16 11l5 5-5 5-5-5z" fill="var(--lime)" />
    </svg>
  );
}

/** GitHub's mark, from Octicons (MIT). */
export function GitHubMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8" />
    </svg>
  );
}

export function PillLink({ href, children, ghost }: { href: string; children: ReactNode; ghost?: boolean }) {
  return (
    <a className={`pill ${ghost ? "pill--ghost" : "pill--solid"}`} href={href}>
      {children}
      <span className="pill__arrow" aria-hidden="true">↗</span>
    </a>
  );
}
