import { useEffect, useSyncExternalStore } from "react";

// Decorative motion (the hero's scan, the numbers strip, packets on wires) follows the system's reduced-motion setting
// until the person picks, and the pick is kept. Playback in the feed has its own play and pause.
const KEY = "tripwire:still";
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const listeners = new Set<() => void>();
let chosen = read();

function read(): boolean | undefined {
  const stored = localStorage.getItem(KEY);
  return stored === null ? undefined : stored === "1";
}

const isStill = () => chosen ?? reduced.matches;
const sync = () => document.documentElement.classList.toggle("still", isStill());
sync();

function subscribe(listener: () => void) {
  listeners.add(listener);
  reduced.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    reduced.removeEventListener("change", listener);
  };
}

export const useStill = () => useSyncExternalStore(subscribe, isStill);

export function setStill(still: boolean) {
  chosen = still;
  localStorage.setItem(KEY, still ? "1" : "0");
  sync();
  for (const listener of listeners) listener();
}

export function MotionToggle() {
  const still = useStill();
  return (
    <button className="motion-toggle caps" aria-pressed={still} onClick={() => setStill(!still)}>
      <span aria-hidden="true">{still ? "▶" : "❚❚"}</span> Pause motion
    </button>
  );
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === "Tripwire" ? title : `${title} · Tripwire`;
  }, [title]);
}
