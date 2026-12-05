import type { RunIndex } from "../model/run";
import { fmtCount, runLabel } from "../model/format";
import { FigLabel } from "../ui/marks";

/** The shell's stand-in for a page, until its own PR: it shows the run loaded. */
export function Placeholder({ run, title }: { run: RunIndex; title: string }) {
  const { record } = run;
  const m = record.metrics;
  return (
    <div className="page wrap stack">
      <FigLabel n="0.0">{runLabel({ ...record, learning: Boolean(record.learning) })}</FigLabel>
      <h1 className="h1">{title}</h1>
      <p className="lede">
        {fmtCount(run.events.length)} events, {fmtCount(record.decisions.length)} decisions
        {m ? `, ${m.prevented} of ${m.chains.length} attack chains prevented` : ""}. This page comes in the next pull request.
      </p>
    </div>
  );
}
