import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useHash } from "../data";
import type { AccountSlice, EventSlice, Logged, SignedIn, Slice } from "../engine";
import { parseRoute } from "../route";
import { Logo } from "../ui/marks";
import { useTitle } from "../ui/motion";
import { Loading, Notice } from "../ui/status";
import { ask, DeskError, useDesk } from "./api";
import { AccountDesk, EventDesk, Home, Log } from "./pages";
import { Field, Shown, to } from "./parts";

const LOG = "#/log"; // beside the pages of a run, whose links work here too
type Viewer = { who: SignedIn; onSignedOut: () => void };

/** The analysts' desk (PRD P5): what a live Tripwire stopped, asked and learned, for whoever has signed in. */
export function Desk() {
  const [who, setWho] = useState<SignedIn | null>(); // null: nobody
  const onSignedOut = useCallback(() => setWho(null), []);
  useEffect(() => {
    ask<SignedIn>("desk/session").then(setWho, onSignedOut);
  }, [onSignedOut]);
  if (who === undefined) return <Loading what="the desk" />;
  return who ? <Signed who={who} onSignedOut={onSignedOut} /> : <SignIn onSignedIn={setWho} />;
}

function SignIn({ onSignedIn }: { onSignedIn: (who: SignedIn) => void }) {
  useTitle("Sign in");
  const [{ sending, error }, set] = useState<{ sending?: boolean; error?: string }>({});
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    set({ sending: true });
    ask<SignedIn>("desk/session", "POST", Object.fromEntries(new FormData(e.currentTarget))).then(onSignedIn, (err: Error) => set({ error: err.message }));
  };
  return (
    <main className="page wrap">
      <form className="card notice signin" onSubmit={send}>
        <Logo />
        <h1 className="h3">Sign in to Tripwire's desk</h1>
        <Field label="Name" name="name" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
        {error && <p className="review__error" role="alert">{error}</p>}
        <button className="pill pill--solid" disabled={sending}>{sending ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}

function Signed({ who, onSignedOut }: Viewer) {
  const hash = useHash();
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [hash]);
  return (
    <>
      <button className="skip" onClick={() => main.current?.focus()}>Skip to content</button>
      <DeskNav hash={hash} who={who} onSignedOut={onSignedOut} />
      <main id="main" ref={main} tabIndex={-1}>
        <CurrentPage key={hash} hash={hash} who={who} onSignedOut={onSignedOut} />
      </main>
    </>
  );
}

function CurrentPage({ hash, who, onSignedOut }: Viewer & { hash: string }) {
  const { page } = parseRoute(hash);
  if (hash === LOG) return <LogPage onSignedOut={onSignedOut} />;
  if (page.name === "account") return <AccountPage id={page.accountId} who={who} onSignedOut={onSignedOut} />;
  if (page.name === "decision") return <EventPage id={page.eventId} onSignedOut={onSignedOut} />;
  return <HomePage who={who} onSignedOut={onSignedOut} />;
}

const HomePage = ({ who, onSignedOut }: Viewer) => <Shown load={useDesk<Slice>("desk", onSignedOut)}>{(slice) => <Home slice={slice} mode={who.mode} />}</Shown>;
const LogPage = ({ onSignedOut }: Pick<Viewer, "onSignedOut">) => <Shown load={useDesk<Logged[]>("desk/log", onSignedOut)}>{(lines) => <Log lines={lines} />}</Shown>;

// These two name the tab themselves: the ID may not be on record, or have nothing to show yet.
function EventPage({ id, onSignedOut }: Pick<Viewer, "onSignedOut"> & { id: string }) {
  useTitle(`Decision on ${id}`);
  return <Shown load={useDesk<EventSlice>(`desk/events/${encodeURIComponent(id)}`, onSignedOut)}>{(slice) => <EventDesk id={id} slice={slice} />}</Shown>;
}

function AccountPage({ id, who, onSignedOut }: Viewer & { id: string }) {
  useTitle(`Account ${id}`);
  const load = useDesk<AccountSlice>(`desk/accounts/${encodeURIComponent(id)}`, onSignedOut);
  const unknown = load.error instanceof DeskError && load.error.status === 404;
  if (unknown) return <Notice title={`${id} isn't an account on record`}><a className="link" href={to({ name: "decision", eventId: id })}>Look for an event with this ID</a></Notice>;
  return <Shown load={load}>{(slice) => <AccountDesk id={id} slice={slice} reviewer={who.role === "reviewer"} reload={load.reload} />}</Shown>;
}

function DeskNav({ hash, who, onSignedOut }: Viewer & { hash: string }) {
  const [stuck, setStuck] = useState(false);
  const search = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    location.hash = to({ name: "account", accountId: String(new FormData(e.currentTarget).get("id")).trim() });
    e.currentTarget.reset();
  };
  // Only the server can end a session, so nobody is told they're out before it says so.
  const signOut = () => void ask("desk/session", "DELETE").then(onSignedOut, (err: DeskError) => (err.status === 401 ? onSignedOut() : setStuck(true)));
  const home = parseRoute(hash).page.name === "overview" && hash !== LOG;
  return (
    <header className="nav-wrap">
      <nav className="nav" aria-label="Main">
        <a className="nav__brand" href="#/" aria-label="Tripwire's desk, home"><Logo /><span>TRIPWIRE</span></a>
        <a href="#/" aria-current={home ? "page" : undefined}>Desk</a>
        <a href={LOG} aria-current={hash === LOG ? "page" : undefined}>Log</a>
        <form className="nav__search" role="search" onSubmit={search}>
          <input name="id" aria-label="Account or event ID" placeholder="Account or event ID" required maxLength={64} autoComplete="off" spellCheck={false} />
        </form>
        <span className="nav__who"><span className="badge badge--on">{who.mode}</span> <span>{who.name} <span className="muted">· {who.role}</span></span></span>
        <button className="pill pill--small pill--ghost" onClick={signOut}>{stuck ? "Still signed in: try again" : "Sign out"}</button>
      </nav>
    </header>
  );
}
