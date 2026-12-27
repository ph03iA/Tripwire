import { useMemo, useState, type ReactNode } from "react";
import type { Decision, Outcome, Retrieval, RunRecord } from "../engine";
import { RiskBar } from "../figures/RiskBar";
import { decisionAnatomy, POLICY_TEXT, recoveryNote, REFUSED, splitQuote, traceUrl, type Anatomy, type UsedSignal } from "../model/anatomy";
import { ACTION_LABEL, AGENT_LABEL, AGENTS, count, detailLabel, fmtClock, fmtCount, fmtDate, fmtRisk, fmtTime, kindLabel, runLabel, sentence } from "../model/format";
import { approver, onEvidence } from "../model/patterns";
import { isLive, type RunIndex } from "../model/run";
import { href, type Page } from "../route";
import { FigLabel, Mark, markClass, Meter, PillLink, Shape } from "../ui/marks";
import { useTitle } from "../ui/motion";

type To = (page: Page) => string;
type Ctx = { run: RunIndex; a: Anatomy; to: To };
type Mode = RunRecord["meko"];

const TRIGGER: Record<Decision["trigger"], string> = { sensitive: "a sensitive event", signal: "a strong signal on it" };
const OUTCOME: Record<Outcome, string> = { allowed: "allowed", passed: "code passed: allowed", failed: "code failed: stopped", blocked: "blocked: stopped",
  unanswered: "nobody answered the code: refused", watched: "only noted: nothing was stopped, and no code was asked for" };
const TOOL: Record<Retrieval["tool"], string> = { memory_search: "memory", knowledgebase_search: "knowledge base" };
const TRACE_NOTE: Record<Exclude<Mode, "off">, string> = {
  dry: "A dry run writes nothing to Meko: this ID is its in-process stand-in.",
  on: "Each STEP-UP and BLOCK on the account is a turn in this conversation, with the record as its output, and every search carries its ID. In the Meko portal it's under Observe.",
};
// Not a secret: the portal's Observe link for the project. Vite reads only VITE_ names, from packages/dashboard/.env*.
const PORTAL = import.meta.env.VITE_MEKO_PORTAL_URL as string | undefined;

/** U3, the alert view: one decision taken apart, its record down the side with numbered callouts. */
export function DecisionPage({ run, eventId }: { run: RunIndex; eventId: string }) {
  useTitle(`Decision on ${eventId}`);
  const a = useMemo(() => decisionAnatomy(run, eventId), [run, eventId]);
  const to: To = (page) => href({ runId: run.record.runId, page });
  if (!a) return <NoDecision run={run} eventId={eventId} to={to} />;
  const ctx = { run, a, to };
  const mode = run.record.meko;
  const live = isLive(run); // it quotes nothing and searches nothing before it answers, so those notes are a replay's
  return (
    <div className="page wrap anatomy-page">
      <Head {...ctx} />
      <div className="anatomy">
        <Record {...ctx} />
        <div className="anatomy__notes">
          <Note n={1} title="Signals, by agent" lede="The strongest signal of each type the decision agent saw: on this event, or shared earlier about the account, its device, IP address or payee, in the last 72 hours.">
            <Signals {...ctx} />
          </Note>
          <Note n={2} title="How the risk adds up" lede="Each signal takes its score's share of what the ones before it left, so a second signal can't double the risk.">
            <RiskBar a={a} />
          </Note>
          <Note n={3} title="The policy, and who decided">
            <Policy a={a} />
          </Note>
          <Note n={4} title="The pattern it matched">
            <Pattern {...ctx} />
          </Note>
          {!live && (
            <>
              <Note n={5} title="What it quotes">
                <Quotes a={a} mode={mode} />
              </Note>
              <Note n={6} title="The searches">
                <Searches a={a} mode={mode} />
              </Note>
              <Note n={7} title="The trace">
                <Trace a={a} mode={mode} />
              </Note>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Why there's nothing to take apart. */
function whyNone(run: RunIndex, eventId: string): string | undefined {
  const denial = run.denial.get(eventId);
  if (denial) return REFUSED[denial.rule];
  if (run.waiting?.has(eventId)) return "It's waiting for its one-time code. What's decided on it goes on record once the code is answered or runs out.";
  return run.event.has(eventId) ? "The decision agent didn't review it: not a sensitive event, and no strong signal on it." : undefined;
}

function NoDecision({ run, eventId, to }: { run: RunIndex; eventId: string; to: To }) {
  const [e, denial, why] = [run.event.get(eventId), run.denial.get(eventId), whyNone(run, eventId)];
  return (
    <div className="page wrap">
      <section className="notice card" role="alert">
        <h1 className="h3">No decision on {eventId}{isLive(run) ? "" : " in this run"}</h1>
        {why && <p className="muted">{why}</p>}
        {denial ? (
          <PillLink href={to({ name: "decision", eventId: denial.stopEventId })} ghost>Open the stop</PillLink>
        ) : (
          <PillLink href={to(e ? { name: "account", accountId: e.accountId } : { name: "feed" })} ghost>{e ? `Open ${e.accountId}'s timeline` : "Open the live feed"}</PillLink>
        )}
      </section>
    </div>
  );
}

function Head({ run, a, to }: Ctx) {
  const d = a.decision;
  return (
    <header className="anatomy-head">
      <FigLabel n="3.1">{`Anatomy of a decision · ${isLive(run) ? "live" : runLabel({ ...run.record, learning: Boolean(run.record.learning) })}`}</FigLabel>
      <h1 className={`anatomy-head__verdict mark--${markClass(d.action)}`}>
        <span className="sr-only">Decision: </span>
        <Shape kind={d.action} />
        {ACTION_LABEL[d.action]}{" "}
        <span className="anatomy-head__risk num">{fmtRisk(d.risk)}</span>
      </h1>
      <p className="lede">
        {sentence(kindLabel(a.event))} <span className="muted">{detailLabel(a.event)}</span> on{" "}
        <a className="link mono" href={to({ name: "account", accountId: d.accountId })}>{d.accountId}</a>,{" "}
        <span className="num">{fmtDate(d.ts)} · {fmtClock(d.ts, true)}</span> UTC.
      </p>
      <figure className="anatomy-head__why card card--dashed">
        <figcaption className="caps muted">The record's reasoning{a.modelDecided ? `, by ${d.decidedBy}` : ""}</figcaption>
        <blockquote>{d.reasoning}</blockquote>
      </figure>
    </header>
  );
}

/** The decision record, as stored: the numbers point to the notes that take each part apart. */
function Record({ run, a, to }: Ctx) {
  const d = a.decision;
  return (
    <aside className="record card" aria-label="The decision record">
      <p className="record__head caps">
        <span>Decision record</span>
        <span className="muted mono">{d.eventId}</span>
      </p>
      <dl>
        <Row label="Account"><a className="link mono" href={to({ name: "account", accountId: d.accountId })}>{d.accountId}</a></Row>
        <Row label="When"><span className="num">{fmtTime(d.ts)}</span></Row>
        <Row label="Trigger">{TRIGGER[d.trigger]}</Row>
        <Row n={1} label="Signals"><span className="mono">{a.used.map((s) => s.ruleId).join(", ") || "none"}</span></Row>
        <Row n={2} label="Risk"><Meter risk={d.risk} /></Row>
        <Row n={3} label="Policy"><span className="mono">{a.policyRule ?? "none"}</span></Row>
        <Row n={4} label="Pattern">{a.pattern ? <span className="chip chip--meko chip--wrap">{a.pattern.memoryId ?? a.pattern.case.accountId}</span> : "none"}</Row>
        <Row label="Action"><Mark kind={d.action} /></Row>
        <Row label="Outcome">{OUTCOME[d.outcome]}</Row>
        {d.recovery && <Row label="Recovery code">{recoveryNote(d)}</Row>}
        {!isLive(run) && <MekoRows d={d} mode={run.record.meko} />}
      </dl>
    </aside>
  );
}

/** What the record took from Meko. A live decision takes nothing: it never waits for Meko. */
const MekoRows = ({ d, mode }: { d: Decision; mode: Mode }) => (
  <>
    <Row n={5} label="Quotes">{count(d.quotes.length, "passage")}</Row>
    <Row n={6} label="Searches">{mode === "off" ? "none: Meko off" : count(d.retrievals.length, "search", "searches")}</Row>
    <Row n={7} label="Trace"><span className="mono">{d.conversationId ? `${d.conversationId.slice(0, 12)}…` : "none"}</span></Row>
  </>
);

function Row({ n, label, children }: { n?: number; label: string; children: ReactNode }) {
  return (
    <div className="record__row">
      <dt>
        {n !== undefined && <Callout n={n} />}
        <span className="caps muted">{label}</span>
      </dt>
      <dd>{children}</dd>
    </div>
  );
}

const Callout = ({ n }: { n: number }) => <span className="callout" aria-hidden="true">{n}</span>;

function Note({ n, title, lede, children }: { n: number; title: string; lede?: string; children: ReactNode }) {
  return (
    <section className="note" aria-labelledby={`note-${n}`}>
      <h2 className="note__title h3" id={`note-${n}`}>
        <Callout n={n} />
        {title}
      </h2>
      {lede && <p className="note__lede muted">{lede}</p>}
      {children}
    </section>
  );
}

function Signals({ run, a, to }: Ctx) {
  return (
    <div className="agents4">
      {AGENTS.map((agent) => {
        const mine = a.used.filter((s) => s.agent === agent);
        return (
          <article key={agent} className={mine.length > 0 ? "agent4 card" : "agent4 card card--dashed"}>
            <h3 className="caps">{AGENT_LABEL[agent]}</h3>
            {mine.length === 0 && <p className="muted">nothing used</p>}
            {mine.map((s) => (
              <div key={s.key} className="signal">
                <p className="signal__head">
                  <span className="mono">{s.ruleId}</span>
                  <span className={s.type === "pattern_match" ? "chip chip--meko" : "chip"}>{s.type} <b>{fmtRisk(s.score)}</b></span>
                </p>
                <p className="signal__evidence">{s.evidence}</p>
                <p className="signal__meta muted">
                  <Origin run={run} s={s} a={a} to={to} />
                  {s.base !== undefined && ` · its rule's ${fmtRisk(s.base)}, boosted after a loss`}
                  {s.memoryId && ` · Meko memory ${s.memoryId}`}
                </p>
              </div>
            ))}
          </article>
        );
      })}
    </div>
  );
}

/** Where a signal came from: this event, or an earlier one, maybe on another account that shares the device, IP or payee. */
function Origin({ run, s, a, to }: { run: RunIndex; s: UsedSignal; a: Anatomy; to: To }) {
  const from = run.event.get(s.eventId);
  if (s.eventId === a.event.id || !from) return <>on this event</>;
  return (
    <>
      shared from the {kindLabel(from)} at <span className="num">{fmtTime(from.ts)}</span>
      {from.accountId !== a.event.accountId && (
        <> on <a className="link mono" href={to({ name: "account", accountId: from.accountId })}>{from.accountId}</a></>
      )}
    </>
  );
}

function Policy({ a }: { a: Anatomy }) {
  const text = a.policyRule ? POLICY_TEXT[a.policyRule] : undefined;
  return (
    <div className="policy">
      <p className="policy__rule">
        <span className="mono">{a.policyRule ?? "no policy rule"}</span>
        {text && <span>{sentence(text.endsWith(".") ? text : `${text}.`)}</span>}
      </p>
      <WhoDecided d={a.decision} />
    </div>
  );
}

/** M2.5: with --agents llm a model decides inside the guardrails, and the record keeps what the rules alone would have done. */
function WhoDecided({ d }: { d: Decision }) {
  if (d.decidedBy === undefined) return <p className="muted">The rules decided: no model was asked.</p>;
  const model = d.decidedBy !== "rules";
  return (
    <div className="who">
      {model ? <p>The model <b className="mono">{d.decidedBy}</b> decided <Mark kind={d.action} risk={d.risk} />.</p> : <p>The rules decided, without a model call.</p>}
      {model && d.rules && <p>The rules alone said <Mark kind={d.rules.action} risk={d.rules.risk} />.</p>}
      {(d.guardrails ?? []).map((g) => <p key={g} className="who__guardrail mono">{g}</p>)}
      {d.needMore && <p className="muted">It asked for one more search, on {d.needMore.entity}: {count(d.needMore.found, "signal")} found.</p>}
      {d.modelCalls !== undefined && <p className="muted num">{count(d.modelCalls, "model call")}{d.tokens ? ` · ${fmtCount(d.tokens.total)} tokens` : ""}</p>}
    </div>
  );
}

function Quotes({ a, mode }: { a: Anatomy; mode: Mode }) {
  const d = a.decision;
  if (mode === "off") return <p className="muted">Meko is off in this run, so there's no playbook or policy to quote from.</p>;
  if (d.action === "ALLOW") return <p className="muted">An ALLOW quotes nothing: only a STEP-UP or a BLOCK quotes the playbook and the policy (C3).</p>;
  return (
    <div className="quotes">
      {d.quotes.map((q, i) => {
        const { section, body } = splitQuote(q.text);
        return (
          <figure key={i} className="quote">
            <figcaption className="caps">{section ?? q.documentId}</figcaption>
            <blockquote>{body}</blockquote>
          </figure>
        );
      })}
      {(d.missingQuotes ?? []).map((m) => <p key={m} className="card card--dashed quote--missing muted">No {m} passage came back from the search.</p>)}
    </div>
  );
}

function Pattern({ run, a, to }: Ctx) {
  const p = a.pattern;
  if (!p) return <p className="muted">{run.record.cases ? "No learned pattern matched this event." : "No learned pattern matched: this run doesn't learn."}</p>;
  const k = p.case;
  return (
    <div className="pattern card">
      <p className="pattern__title">
        {p.memoryId && <span className="chip chip--meko chip--wrap">{p.memoryId}</span>} {k.title}
      </p>
      <p>
        Learned from <a className="link mono" href={to({ name: "account", accountId: k.accountId })}>{k.accountId}</a>'s case, closed{" "}
        <span className="num">{fmtTime(k.closedAt)}</span> {k.reason === "stopped" ? "after the stop" : "after the money was lost"}.{" "}
        {approver(k)} approved the draft{k.review ? ` on ${fmtTime(k.review.at)}` : ""}{onEvidence(k)}, and only then {p.memoryId ? "was it saved as a memory" : "did it count"}.
      </p>
      {k.reason === "stopped" && <PillLink href={to({ name: "decision", eventId: k.closedBy })} ghost>Take that stop apart</PillLink>}
    </div>
  );
}

function Searches({ a, mode }: { a: Anatomy; mode: Mode }) {
  const rs = a.decision.retrievals;
  if (mode === "off") return <p className="muted">Meko is off in this run: no searches.</p>;
  if (rs.length === 0) return <p className="muted">No Meko search for this event.</p>;
  return (
    <>
      {mode === "dry" && <p className="note__lede muted">A dry run answers these in-process: they're counted, not sent.</p>}
      <ol className="searches">
        {rs.map((r, i) => (
          <li key={i} className="search">
            <p className="search__who caps muted">
              {who(r.agent)} · {TOOL[r.tool]} · <span className="mono">{r.datapack}</span>
            </p>
            <p className="search__query mono">{r.query}</p>
            <p className="search__got num muted">
              {fmtCount(r.returnedIds.length)} returned · {fmtCount(r.usedIds.length)} used{r.timedOut?.length ? ` · ${r.timedOut.length} still missing` : ""}
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}

const who = (id: string) => {
  const name = id.replace(/^tripwire:/, "");
  return `${(AGENT_LABEL as Record<string, string>)[name] ?? sentence(name)} agent`;
};

function Trace({ a, mode }: { a: Anatomy; mode: Mode }) {
  const id = a.decision.conversationId;
  if (mode === "off") return <p className="muted">Meko is off in this run: no case conversation, so no trace.</p>;
  if (!id) return <p className="muted">No case conversation for this decision.</p>;
  const url = mode === "on" ? traceUrl(PORTAL, id) : undefined;
  return (
    <div className="trace">
      <p className="caps muted">Case conversation</p>
      <p className="trace__id">
        <code className="mono">{id}</code>
        <CopyButton text={id} />
      </p>
      <p className="muted">{TRACE_NOTE[mode]}</p>
      {url && (
        <a className="pill pill--ghost" href={url} target="_blank" rel="noreferrer">
          Open the trace in Meko<span className="pill__arrow" aria-hidden="true">↗</span>
        </a>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false));
  return (
    <>
      <button className="copy" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      <span className="sr-only" aria-live="polite">{copied ? "Copied" : ""}</span>
    </>
  );
}
