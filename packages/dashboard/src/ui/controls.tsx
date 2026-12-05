import type { ReactNode } from "react";

type Option<T> = { value: T; label: ReactNode; name?: string };

/** One choice of a few, as native radios styled as a pill row: arrow keys move between them. */
export function Segmented<T extends string | number>({ legend, name, options, value, onChange }: {
  legend: string;
  name: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="seg">
      <legend className="sr-only">{legend}</legend>
      {options.map((o) => (
        <label key={String(o.value)} className="seg__opt">
          <input type="radio" name={name} checked={o.value === value} onChange={() => onChange(o.value)} aria-label={o.name} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** A labelled on/off switch: a native checkbox underneath. */
export function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}
