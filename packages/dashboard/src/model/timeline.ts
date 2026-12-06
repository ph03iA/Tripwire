import { fmtClock, fmtDate } from "./format";
import type { RunIndex } from "./run";

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Playback speeds: simulated time per second of watching. The whole 14-day run takes 56 s at 6 h/s. */
export const SPEEDS = [
  { label: "1 h/s", name: "One hour a second", perSecond: HOUR },
  { label: "6 h/s", name: "Six hours a second", perSecond: 6 * HOUR },
  { label: "1 d/s", name: "One day a second", perSecond: DAY },
] as const;

export const clamp = (run: RunIndex, t: number) => Math.min(run.end, Math.max(run.start, t));
export const fraction = (run: RunIndex, t: number) => (run.end > run.start ? (t - run.start) / (run.end - run.start) : 0);

// The playhead is a slider: arrows move it an hour (a day with Shift), Page keys six hours, Home and End to the ends.
const back = (t: number, shift: boolean) => t - (shift ? DAY : HOUR);
const on = (t: number, shift: boolean) => t + (shift ? DAY : HOUR);
const KEYS: Record<string, (t: number, shift: boolean, run: RunIndex) => number> = {
  ArrowLeft: back,
  ArrowDown: back,
  ArrowRight: on,
  ArrowUp: on,
  PageDown: (t) => t - 6 * HOUR,
  PageUp: (t) => t + 6 * HOUR,
  Home: (_t, _s, run) => run.start,
  End: (_t, _s, run) => run.end,
};

/** Where a key moves the playhead, inside the run; undefined for a key the playhead doesn't take. */
export function keyStep(run: RunIndex, t: number, key: string, shift: boolean): number | undefined {
  const move = KEYS[key];
  return move && clamp(run, move(t, shift, run));
}

const STEPS = [5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];

/** Round UTC times for an axis from lo to hi: the smallest step that gives at most `max` of them. */
export function timeTicks(lo: number, hi: number, max = 8): number[] {
  const step = STEPS.find((s) => (hi - lo) / s <= max) ?? STEPS.at(-1)!;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(t);
  return out;
}

/** The row of each mark at `xs` px, in order: the first row whose newest mark is at least `gap` px back, so close marks stack. */
export function stackRows(xs: number[], gap: number): number[] {
  const newest: number[] = []; // each row's newest mark
  return xs.map((x) => {
    const free = newest.findIndex((at) => x - at >= gap);
    const row = free < 0 ? newest.length : free;
    newest[row] = x;
    return row;
  });
}

/** An axis label: the date at midnight, the clock otherwise. */
export const tickLabel = (t: number) => (t % DAY === 0 ? fmtDate(t) : fmtClock(t));
