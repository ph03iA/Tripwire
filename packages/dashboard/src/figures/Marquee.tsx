import type { ReactNode } from "react";

/** A strip of facts that drifts sideways; it pauses on hover or focus and with "Pause motion", and wraps when motion is reduced. */
export function Marquee({ label, items }: { label: string; items: ReactNode[] }) {
  const row = (hidden: boolean) => (
    <ul className="marquee__track" aria-hidden={hidden || undefined}>
      {items.map((item, i) => (
        <li key={i}>
          {item}
          <span className="marquee__sep" aria-hidden="true">◆</span>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="marquee caps" aria-label={label} tabIndex={0}>
      {row(false)}
      {row(true)}
    </section>
  );
}
