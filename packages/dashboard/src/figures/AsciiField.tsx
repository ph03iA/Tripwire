import { useEffect, useRef } from "react";
import { field, type FieldCell, type Tone } from "../model/field";
import type { RunIndex } from "../model/run";
import { useStill } from "../ui/motion";

const CELL_H = 16;
const NOISE = " .·:-=+";
const SCAN_MS = 16_000;
const BAND = 150;

type Palette = { muted: string; text: string; lime: string; block: string };
type Layout = { w: number; h: number; cw: number; layer: HTMLCanvasElement; byCol: FieldCell[][] };

const TONE: Record<Tone, { color: keyof Palette; alpha: number }> = {
  event: { color: "muted", alpha: 0.5 },
  attack: { color: "text", alpha: 0.95 },
  refused: { color: "block", alpha: 0.7 },
  stop: { color: "block", alpha: 1 },
};

/** The run's events as a field of glyphs, with a lime scan line passing over them. Decorative: the legend says what it shows. */
export function AsciiField({ run }: { run: RunIndex }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useStill();
  useEffect(() => paintField(ref.current!, run, still), [run, still]);
  return <canvas ref={ref} className="ascii" aria-hidden="true" />;
}

function paintField(canvas: HTMLCanvasElement, run: RunIndex, still: boolean): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim();
  const font = `12px ${token("--font-mono")}`;
  const palette: Palette = { muted: token("--muted"), text: token("--text"), lime: token("--lime"), block: token("--block") };
  let layout: Layout | undefined;
  let frame = 0;
  let onScreen = true;

  const paint = (now: number) => {
    if (!layout) return;
    ctx.clearRect(0, 0, layout.w, layout.h);
    ctx.drawImage(layout.layer, 0, 0, layout.w, layout.h);
    if (!still) scan(ctx, layout, now, font, palette.lime);
  };
  const loop = (now: number) => {
    if (onScreen) paint(now);
    frame = requestAnimationFrame(loop);
  };
  const resize = new ResizeObserver(() => {
    layout = build(canvas, ctx, run, font, palette);
    paint(performance.now());
  });
  const visible = new IntersectionObserver(([entry]) => (onScreen = entry?.isIntersecting ?? true));
  resize.observe(canvas);
  visible.observe(canvas);
  if (!still) frame = requestAnimationFrame(loop);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    visible.disconnect();
  };
}

/** Everything that doesn't move, drawn once per size: the faint noise, the wires, and one glyph per cell. */
function build(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, run: RunIndex, font: string, palette: Palette): Layout {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const { width: w, height: h } = canvas.getBoundingClientRect();
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = font;
  const cw = Math.ceil(ctx.measureText("0").width + 2);
  const [cols, rows] = [Math.max(1, Math.floor(w / cw)), Math.max(1, Math.floor(h / CELL_H))];
  const { cells, wires } = field(run, cols, rows);
  const layer = document.createElement("canvas");
  [layer.width, layer.height] = [canvas.width, canvas.height];
  const g = layer.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.font = font;
  g.textBaseline = "middle";
  noise(g, cols, rows, cw, palette.muted, run.record.seed);
  g.fillStyle = palette.lime;
  g.globalAlpha = 0.24;
  for (const wire of wires) g.fillRect(Math.round(wire.col * cw + cw / 2), 0, 1, h);
  for (const cell of cells) glyph(g, cell, cw, palette);
  g.globalAlpha = 1;
  const byCol: FieldCell[][] = Array.from({ length: cols }, () => []);
  for (const cell of cells) byCol[cell.col]!.push(cell);
  return { w, h, cw, layer, byCol };
}

function glyph(g: CanvasRenderingContext2D, cell: FieldCell, cw: number, palette: Palette) {
  const { color, alpha } = TONE[cell.tone];
  g.globalAlpha = alpha;
  g.fillStyle = palette[color];
  g.shadowColor = palette.block;
  g.shadowBlur = cell.tone === "stop" ? 14 : 0;
  g.fillText(cell.tone === "stop" ? "X" : cell.ch, cell.col * cw + 1, cell.row * CELL_H + CELL_H / 2);
  g.shadowBlur = 0;
}

/** A faint, seeded texture, so the field reads as one surface. */
function noise(g: CanvasRenderingContext2D, cols: number, rows: number, cw: number, color: string, seed: number) {
  let s = (seed * 2_654_435_761) >>> 0 || 1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4_294_967_296;
  };
  g.fillStyle = color;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = rand();
      if (v < 0.55) continue;
      g.globalAlpha = 0.04 + (v - 0.55) * 0.3;
      g.fillText(NOISE[1 + Math.floor(((v - 0.55) / 0.45) * (NOISE.length - 1))] ?? ".", c * cw + 1, r * CELL_H + CELL_H / 2);
    }
  }
}

/** The playhead: a lime band sweeping across time, lighting the events it passes. */
function scan(ctx: CanvasRenderingContext2D, l: Layout, now: number, font: string, lime: string) {
  const x = ((now % SCAN_MS) / SCAN_MS) * (l.w + 2 * BAND) - BAND;
  const band = ctx.createLinearGradient(x - BAND, 0, x + BAND, 0);
  band.addColorStop(0, `${lime}00`);
  band.addColorStop(0.5, `${lime}14`);
  band.addColorStop(1, `${lime}00`);
  ctx.fillStyle = band;
  ctx.fillRect(x - BAND, 0, 2 * BAND, l.h);
  ctx.fillStyle = lime;
  ctx.globalAlpha = 0.55;
  ctx.fillRect(Math.round(x), 0, 1, l.h);
  ctx.font = font;
  ctx.textBaseline = "middle";
  const col = Math.floor(x / l.cw);
  for (let c = col - 2; c <= col; c++) {
    ctx.globalAlpha = 1 - (col - c) * 0.3;
    for (const cell of l.byCol[c] ?? []) ctx.fillText(cell.ch, cell.col * l.cw + 1, cell.row * CELL_H + CELL_H / 2);
  }
  ctx.globalAlpha = 1;
}
