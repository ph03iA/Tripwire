import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { Chapter, Tick } from "../model/feed";
import { fmtDate, fmtTime } from "../model/format";
import type { RunIndex } from "../model/run";
import { DAY, fraction, keyStep, stackRows, timeTicks } from "../model/timeline";
import { markClass, ShapeAt } from "../ui/marks";

// How tall each tick stands: the riskier the answer, the taller (and each has its color and, in the feed, its word).
const TOP: Record<Tick["action"], string> = { BLOCK: "6%", REFUSED: "6%", STEP_UP: "28%", ALLOW: "54%" };
const pct = (run: RunIndex, t: number) => `${(fraction(run, t) * 100).toFixed(3)}%`;
const CHAPTER_Y = 7; // the chapters ride along the top, above the tallest ticks
const CHAPTER_GAP = 13; // px between two chapters' centers, or the later one hangs a row lower: a mark is 11 px wide
const CHAPTER_ROW = 12; // px

type Props = { run: RunIndex; ticks: Tick[]; chapters: Chapter[]; t: number; onSeek: (t: number) => void; onScrub: () => void };

/**
 * The playback strip (R1): the run's 14 days with one tick per decision or refusal, its chapters (U6), and the lime
 * playhead. It's a slider: drag it, or use the arrow keys (an hour, a day with Shift), Page Up and Down (six hours),
 * Home and End.
 */
export function Strip({ run, ticks, chapters, t, onSeek, onScrub }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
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
        <StripTicks run={run} ticks={ticks} chapters={chapters} width={width} />
        <rect className="strip__future" x={x} y="0" width={`${(100 - fraction(run, t) * 100).toFixed(3)}%`} height="80%" />
        <line className="strip__head" x1={x} x2={x} y1="0" y2="80%" />
        <circle className="strip__knob" cx={x} cy="0" r="5" />
      </svg>
    </div>
  );
}

/** The element's width in px, measured before the first paint and again whenever it changes. */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

type TicksProps = { run: RunIndex; ticks: Tick[]; chapters: Chapter[]; width: number };

/** What doesn't move: the day lines, the ticks and the chapters, drawn once per run and width. */
const StripTicks = memo(function StripTicks({ run, ticks, chapters, width }: TicksProps) {
  const rows = stackRows(chapters.map((c) => fraction(run, c.t) * width), CHAPTER_GAP);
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
      {chapters.map((c, i) => (
        <ChapterAt key={`${c.t} ${c.title}`} run={run} chapter={c} y={String(CHAPTER_Y + (width ? rows[i]! : 0) * CHAPTER_ROW)} />
      ))}
    </>
  );
});

/** A chapter: the stop's mark, or a dot for a takeover (red) or a pattern's approval (Meko's violet), with its title on hover. */
function ChapterAt({ run, chapter: c, y }: { run: RunIndex; chapter: Chapter; y: string }) {
  const x = pct(run, c.t);
  return (
    <g className="strip__chapter">
      <title>{`${fmtTime(c.t)} · ${c.title}`}</title>
      {c.kind === "TAKEN" || c.kind === "APPROVED" ? (
        <circle className={`strip__dot strip__dot--${c.kind.toLowerCase()}`} cx={x} cy={y} r="4" />
      ) : (
        <ShapeAt kind={c.kind} x={x} y={y} size={11} />
      )}
    </g>
  );
}
