import { useLayoutEffect, useState, type RefObject } from "react";

export type WirePath = { id: string; from: string; to: string; d: string };
type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/**
 * Curved wires between the elements marked `data-node` inside `box`, measured from the page as laid out, so they
 * follow the grid at every width: across when the target is to the right of the source, down otherwise.
 */
export function useWires(box: RefObject<HTMLElement | null>, edges: readonly (readonly [string, string])[]) {
  const [state, setState] = useState<{ paths: WirePath[]; w: number; h: number }>({ paths: [], w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const origin = el.getBoundingClientRect();
      const k = origin.width ? el.offsetWidth / origin.width : 1; // undo a CSS scale on the way: the wires are drawn in layout px
      const rect = (id: string) => el.querySelector(`[data-node="${id}"]`)?.getBoundingClientRect();
      const paths = edges.flatMap(([from, to]) => {
        const [a, b] = [rect(from), rect(to)];
        return a && b ? [{ id: `${from}-${to}`, from, to, d: curve(a, b, origin, k) }] : [];
      });
      setState({ paths, w: el.offsetWidth, h: el.offsetHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void document.fonts.ready.then(measure); // the cards change height when the fonts arrive
    return () => observer.disconnect();
  }, [box, edges]);
  return state;
}

export function curve(a: Box, b: Box, o: Pick<Box, "left" | "top">, k = 1): string {
  const x = (v: number) => Math.round((v - o.left) * k * 10) / 10;
  const y = (v: number) => Math.round((v - o.top) * k * 10) / 10;
  if (b.left >= a.right - 1) {
    const [x1, y1, x2, y2] = [x(a.right), y(a.top + a.height / 2), x(b.left), y(b.top + b.height / 2)];
    const mid = (x1 + x2) / 2;
    return `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
  }
  const [x1, y1, x2, y2] = [x(a.left + a.width / 2), y(a.bottom), x(b.left + b.width / 2), y(b.top)];
  const mid = (y1 + y2) / 2;
  return `M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
}
