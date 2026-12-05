import type { TripwireEvent } from "../engine";
import { chains } from "./chains";
import { isRefused, type RunIndex } from "./run";

/** How an event shows in the hero's field: any event, an attack step, refused, or where a chain was stopped. */
export type Tone = "event" | "attack" | "refused" | "stop";
export type FieldCell = { col: number; row: number; ch: string; tone: Tone };
export type Wire = { col: number; row: number; chainId: string };

const RANK: Record<Tone, number> = { event: 0, attack: 1, refused: 2, stop: 3 };
const GLYPH: Record<TripwireEvent["kind"], string> = {
  login: "o", transaction: "$", account_change: "#", password_reset: "%", support_contact: "@", step_up_result: ".",
};
export const glyphOf = (e: TripwireEvent) => (e.kind === "login" && !e.success ? "x" : GLYPH[e.kind]);

/**
 * The hero's artwork is the run itself: one glyph per event, time across and accounts down. When events share a cell,
 * the one that matters most shows. A wire marks each chain where it was stopped.
 */
export function field(run: RunIndex, cols: number, rows: number): { cells: FieldCell[]; wires: Wire[] } {
  const accounts = [...run.eventsOf.keys()].sort();
  const rowOf = new Map(accounts.map((a, i) => [a, Math.floor((i * rows) / accounts.length)]));
  const span = Math.max(1, run.end - run.start);
  const colOf = (t: number) => Math.min(cols - 1, Math.floor(((t - run.start) / span) * cols));
  const stops = new Map(chains(run).flatMap((c) => (c.stopEventId ? [[c.stopEventId, c.chainId] as const] : [])));
  const cells = new Map<number, FieldCell>();
  run.events.forEach((e, i) => {
    const cell: FieldCell = { col: colOf(run.times[i]!), row: rowOf.get(e.accountId)!, ch: glyphOf(e), tone: toneOf(run, e, stops) };
    const key = cell.row * cols + cell.col;
    const held = cells.get(key);
    if (!held || RANK[cell.tone] >= RANK[held.tone]) cells.set(key, cell);
  });
  const wires = [...stops].map(([eventId, chainId]) => {
    const e = run.event.get(eventId)!;
    return { col: colOf(Date.parse(e.ts)), row: rowOf.get(e.accountId)!, chainId };
  });
  return { cells: [...cells.values()], wires };
}

function toneOf(run: RunIndex, e: TripwireEvent, stops: Map<string, string>): Tone {
  if (stops.has(e.id)) return "stop";
  if (isRefused(run, e.id)) return "refused";
  return run.label.get(e.id)?.attack ? "attack" : "event";
}
