import type { ReactNode } from "react";

/** A page that can't show: what went wrong, and what to do about it. */
export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page wrap">
      <section className="notice card" role="alert">
        <h1 className="h3">{title}</h1>
        <p className="muted">{children}</p>
      </section>
    </div>
  );
}

export function Loading({ what = "the run" }: { what?: string }) {
  return (
    <div className="loading" role="status">
      <span className="caps">Loading {what}</span>
      <span className="cursor" aria-hidden="true" />
    </div>
  );
}
