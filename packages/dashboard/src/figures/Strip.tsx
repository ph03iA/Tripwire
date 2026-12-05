import { memo, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { Tick } from "../model/feed";
import { fmtDate, fmtTime } from "../model/format";
import type { RunIndex } from "../model/run";
import { DAY, fraction, keyStep, timeTicks } from "../model/timeline";
import { markClass } from "../ui/marks";

// How tall each tick stands: the riskier the answer, the taller (and each has its color and, in the feed, its word).
const TOP: Record<Tick["action"], string> = { BLOCK: "6%", REFUSED: "6%", STEP_UP: "28%", ALLOW: "54%" };
const pct = (run: RunIndex, t: number) => `${(fraction(run, t) * 100).toFixed(3)}%`;

type Props = { run: RunIndex; ticks: Tick[]; t: number; onSeek: (t: number) => void; onScrub: () => void };

/**
 * The playback strip (R1): the run's 14 days with one tick per decision or refusal, and the lime playhead. It's a
 * slider: drag it, or use the arrow keys (an hour, a day with Shift), Page Up and Down (six hours), Home and End.
 */
export function Strip({ run, ticks, t, onSeek, onScrub }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return run.start + ((clientX - r.left) / r.width) * (run.end - run.start);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    onScrub();
    onSeek(at(e.clientX));
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) onSeek(at(e.clientX));
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = keyStep(run, t, e.key, e.shiftKey);
    if (next === undefined) return;
    e.preventDefault();
    onScrub();
    onSeek(next);
  };
  const x = pct(run, t);
  return (
    <div
      ref={ref}
      className="strip"
      role="slider"
      tabIndex={0}
      aria-label="Playhead"
      aria-valuemin={run.start}
      aria-valuemax={run.end}
      aria-valuenow={Math.round(t)}
      aria-valuetext={`${fmtTime(t)} UTC`}
      onPointerDown={down}
      onPointerMove={move}
      onKeyDown={key}
    >
      <svg className="strip__svg" aria-hidden="true">
        <StripTicks run={run} ticks={ticks} />
        <rect className="strip__future" x={x} y="0" width={`${(100 - fraction(run, t) * 100).toFixed(3)}%`} height="80%" />
        <line className="strip__head" x1={x} x2={x} y1="0" y2="80%" />
        <circle className="strip__knob" cx={x} cy="0" r="5" />
      </svg>
    </div>
  );
}

/** What doesn't move: the day lines and the ticks, drawn once per run. */
const StripTicks = memo(function StripTicks({ run, ticks }: { run: RunIndex; ticks: Tick[] }) {
  return (
    <>
      {timeTicks(run.start, run.end, 20).map((d) => (
        <g key={d} className={(d / DAY) % 2 ? "strip__day strip__day--odd" : "strip__day"}>
          <line x1={pct(run, d)} x2={pct(run, d)} y1="0" y2="80%" />
          <text x={pct(run, d)} y="100%" dx="3">{fmtDate(d)}</text>
        </g>
      ))}
      {ticks.map((k) => (
        <line key={k.eventId} className={`strip__tick strip__tick--${markClass(k.action)}`} x1={pct(run, k.t)} x2={pct(run, k.t)} y1={TOP[k.action]} y2="80%" />
      ))}
    </>
  );
});
