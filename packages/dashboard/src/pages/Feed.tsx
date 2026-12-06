import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentName } from "../engine";
import { EventList } from "../figures/EventList";
import { Strip } from "../figures/Strip";
import { announcement, feedRows, newestAlert, rowOf, ticks as ticksOf, type ActionFilter, type FeedFilter, type Tick } from "../model/feed";
import { AGENT_LABEL, AGENTS, fmtClock, fmtCount, fmtDate, runLabel } from "../model/format";
import { countUpTo, eventsUpTo, type RunIndex } from "../model/run";
import { clamp, SPEEDS } from "../model/timeline";
import { Segmented, Toggle } from "../ui/controls";
import { FigLabel } from "../ui/marks";
import { useStill, useTitle } from "../ui/motion";

const ACTIONS: { value: ActionFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "flagged", label: "Flagged" },
  { value: "ALLOW", label: "ALLOW" },
  { value: "STEP_UP", label: "STEP-UP" },
  { value: "BLOCK", label: "BLOCK" },
];
const SAY_EVERY_MS = 4000; // a screen reader hears at most one alert this often, the newest

/** The live feed (U1, R1): the recorded run played back, with its decisions coming in as they happened. */
export function Feed({ run }: { run: RunIndex }) {
  useTitle("Live feed");
  const play = usePlayback(run);
  const [filter, setFilter] = useState<FeedFilter>({ action: "all" });
  const [truth, setTruth] = useState(false);
  const all = useMemo(() => ticksOf(run), [run]);
  const n = eventsUpTo(run, play.t);
  const { rows, total } = useMemo(() => feedRows(run, run.times[n - 1] ?? run.start - 1, filter), [run, n, filter]);
  const said = useAnnouncer(run, all, play.t, play.playing);
  return (
    <div className="page wrap feed-page">
      <header className="feed-head">
        <div className="stack">
          <FigLabel n="1.1">{`Live feed · ${runLabel({ ...run.record, learning: Boolean(run.record.learning) })}`}</FigLabel>
          <h1 className="h1">The run,<br /><span className="muted">replayed.</span></h1>
          <p className="lede">
            Every event of the recorded run in order, with what each agent found and what was decided. Playback reads the record: it calls no Meko.
          </p>
        </div>
        <Clock run={run} t={play.t} events={n} ticks={all} />
      </header>
      <section className="player card" aria-label="Playback">
        <div className="player__bar">
          <button className="play" onClick={play.playing ? play.pause : play.start} aria-label={play.playing ? "Pause" : "Play"}>
            <span aria-hidden="true">{play.playing ? "❚❚" : "▶"}</span>
          </button>
          <Segmented legend="Speed" name="speed" options={SPEEDS.map((s) => ({ value: s.perSecond, label: s.label, name: s.name }))} value={play.speed} onChange={play.setSpeed} />
          <p className="player__hint caps">Drag the strip, or use the arrow keys (Shift: a day)</p>
        </div>
        <Strip run={run} ticks={all} t={play.t} onSeek={play.seek} onScrub={play.pause} />
      </section>
      <div className="filters">
        <Segmented legend="Show" name="action" options={ACTIONS} value={filter.action} onChange={(action) => setFilter({ ...filter, action })} />
        <label className="select">
          <span className="caps muted">Agent</span>
          <select value={filter.agent ?? ""} onChange={(e) => setFilter({ action: filter.action, ...(e.target.value ? { agent: e.target.value as AgentName } : {}) })}>
            <option value="">All agents</option>
            {AGENTS.map((a) => (
              <option key={a} value={a}>{AGENT_LABEL[a]}</option>
            ))}
          </select>
        </label>
        <Toggle checked={truth} onChange={setTruth}>Ground truth</Toggle>
      </div>
      <p className="sr-only" aria-live="polite">{said}</p>
      {total === 0 ? (
        <p className="card card--dashed empty muted">No matching events yet. Press play, or drag the strip.</p>
      ) : (
        <EventList run={run} rows={rows} truth={truth} label="Events, newest first" />
      )}
      {total > rows.length && <p className="events__more muted">The newest {rows.length} of {fmtCount(total)} matching events.</p>}
    </div>
  );
}

/** The playhead's time, and what has happened up to it. */
function Clock({ run, t, events, ticks }: { run: RunIndex; t: number; events: number; ticks: Tick[] }) {
  const times = useMemo(() => ({
    decided: ticks.filter((k) => k.action !== "REFUSED").map((k) => k.t),
    flagged: ticks.filter((k) => k.action !== "ALLOW").map((k) => k.t), // STEP-UP, BLOCK or refused at the door
  }), [ticks]);
  return (
    <div className="clock" aria-hidden="true">
      <p className="clock__date caps">{fmtDate(t)} · UTC</p>
      <p className="clock__time">{fmtClock(t, true)}</p>
      <dl className="clock__counts">
        <div><dt className="caps">events</dt><dd className="num">{fmtCount(events)} <span className="muted">/ {fmtCount(run.events.length)}</span></dd></div>
        <div><dt className="caps">decisions</dt><dd className="num">{fmtCount(countUpTo(times.decided, t))}</dd></div>
        <div><dt className="caps">flagged</dt><dd className="num">{fmtCount(countUpTo(times.flagged, t))}</dd></div>
      </dl>
    </div>
  );
}

/**
 * Playback over the run's time. It plays from the start on opening, at 6 h/s; with reduced motion (or "Pause motion")
 * it opens paused at the end instead, everything already in.
 */
function usePlayback(run: RunIndex) {
  const still = useStill();
  const [opening] = useState(() => ({ t: still ? run.end : run.start, playing: !still }));
  const [t, setT] = useState(opening.t);
  const [playing, setPlaying] = useState(opening.playing);
  const [speed, setSpeed] = useState<number>(SPEEDS[1].perSecond);
  const now = useRef(opening.t); // the loop's copy of t, so a frame never reads a stale one
  const seek = (v: number) => setT((now.current = clamp(run, v)));
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(at) {
      const next = clamp(run, now.current + ((at - last) / 1000) * speed);
      last = at;
      setT((now.current = next));
      if (next >= run.end) setPlaying(false);
      else frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, run]);
  return {
    t,
    playing,
    speed,
    setSpeed,
    seek,
    pause: () => setPlaying(false),
    start: () => {
      if (now.current >= run.end) seek(run.start); // at the end, play starts over
      setPlaying(true);
    },
  };
}

/** The newest STEP-UP, BLOCK or refusal that came in during playback, at most one every few seconds, for aria-live. */
function useAnnouncer(run: RunIndex, all: Tick[], t: number, playing: boolean): string {
  const [said, setSaid] = useState("");
  const since = useRef(t);
  const lastSaid = useRef(0);
  useEffect(() => {
    if (!playing) {
      since.current = t; // a scrub isn't news: the slider says where it is
      return;
    }
    if (performance.now() - lastSaid.current < SAY_EVERY_MS) return;
    const alert = newestAlert(all, since.current, t);
    if (!alert) return;
    lastSaid.current = performance.now();
    since.current = t;
    setSaid(announcement(rowOf(run, run.event.get(alert.eventId)!)));
  }, [run, all, t, playing]);
  return said;
}
