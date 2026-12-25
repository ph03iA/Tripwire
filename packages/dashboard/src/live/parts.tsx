import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import type { Loaded } from "../data";
import type { ActRequest, Logged } from "../engine";
import { fmtTime } from "../model/format";
import { LIVE } from "../model/run";
import { href, type Page } from "../route";
import { Loading, Notice } from "../ui/status";
import { ask } from "./api";

export const to = (page: Page) => href({ runId: LIVE, page });

export const Field = ({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) => (
  <label className="field">
    <span className="caps muted">{label}</span>
    <input required {...input} />
  </label>
);

/** A page once it's there, or why it isn't. When it can't be read again, the last one stays, and says so. */
export function Shown<T>({ load: { data, error }, children }: { load: Loaded<T>; children: (data: T) => ReactNode }) {
  if (data === undefined) return error ? <Notice title="Nothing to show">{error.message}</Notice> : <Loading what="the desk" />;
  return (
    <>
      {error && <p className="stale" role="alert">This page isn't up to date. {error.message}</p>}
      {children(data)}
    </>
  );
}

export type Choice = { label: string; says: string; done: string; act: (reason: string) => ActRequest };

/** What a reviewer can do about something. Each act says what it does and asks for a reason first, and the log keeps the reason. */
export function Acts({ choices, onDone }: { choices: Choice[]; onDone: (said: string) => void }) {
  const [{ picked, sending, error }, set] = useState<{ picked?: Choice; sending?: boolean; error?: string }>({});
  if (!picked) {
    return (
      <div className="review__buttons">
        {choices.map((c) => <button key={c.label} className="pill pill--small pill--ghost" onClick={() => set({ picked: c })}>{c.label}</button>)}
      </div>
    );
  }
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("reason")).trim();
    set({ picked, sending: true });
    ask("desk/acts", "POST", picked.act(reason)).then(() => {
      set({});
      onDone(picked.done);
    }, (err: Error) => set({ picked, error: err.message }));
  };
  return (
    <form className="review review__confirm" onSubmit={send}>
      <p>{picked.says}</p>
      <Field label="Why, for the log" name="reason" maxLength={500} pattern=".*\S.*" title="A reason, in a few words" autoComplete="off" autoFocus />
      <div className="review__buttons">
        <button className="pill pill--small pill--solid" disabled={sending}>{sending ? "Sending…" : picked.label}</button>
        <button type="button" className="pill pill--small pill--ghost" disabled={sending} onClick={() => set({})}>Cancel</button>
      </div>
      {error && <p className="review__error" role="alert">{error}</p>}
    </form>
  );
}

const DID: Record<Logged["did"], string> = { approved: "approved the pattern of", rejected: "rejected the draft of", proved: "proved the pattern of",
  retired: "retired the pattern of", reopened: "gave one more code to" };

export function LogLines({ lines, empty }: { lines: Logged[]; empty: string }) {
  if (lines.length === 0) return <p className="card card--dashed empty muted">{empty}</p>;
  return (
    <ol className="entries entries--log" aria-label="The log, newest first">
      {lines.map((l, i) => (
        <li key={lines.length - i} className="entries__row">
          <span className="muted num">{fmtTime(l.at)}</span>
          <span>
            <b>{l.by}</b> {DID[l.did]} {l.deviceId && <><span className="mono">{l.deviceId}</span> on </>}
            <a className="link mono" href={to({ name: "account", accountId: l.accountId })}>{l.accountId}</a>
          </span>
          <span className="muted">{l.reason}</span>
          <a className="link mono" href={to({ name: "decision", eventId: l.eventId })}>{l.eventId}</a>
        </li>
      ))}
    </ol>
  );
}
