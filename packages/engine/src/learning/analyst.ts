import { type IndicatorKey, type Indicators, measuredKeys } from "./indicators.js";
import { RARE_UA_SHARE } from "../agents/device.js";
import type { Prompt } from "../agents/review.js";
import { clientText } from "../agents/types.js";

/**
 * The analyst agent (PRD L1): when a case closes, it picks the indicators that define a pattern from those code
 * measured, and writes the incident report. Code accepts only measured indicators, and evidence or a person approves the
 * pattern before any agent uses it (L3). It never sees labels (R3): a case closes on a stop, or when the world reports the loss.
 */
export type CaseFacts = { accountId: string; closedBy: string; closedAt: string; reason: "stopped" | "money lost"; indicators: Indicators };
/** A candidate pattern: the indicators that define it, a one-line title, and the incident report. */
export type Draft = { keys: IndicatorKey[]; title: string; report: string };

const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

/** One line per measured indicator (or per key given), led by its key: what the model reads, and what the report shows the approver. */
export function factLines(i: Indicators, keys = measuredKeys(i)): string[] {
  const line: Record<IndicatorKey, () => string> = {
    browser: () => `browser: ${clientText(i.browser!.userAgent)}, on ${pct(i.browser!.share)} of known devices`,
    spray: () => `spray: ${i.spray!.failedLogins} failed logins with that browser string on ${i.spray!.accounts} accounts over ${i.spray!.minutes} min, `
      + `a median ${i.spray!.medianGapS} s apart, in the hour before the close`,
    newDevice: () => "newDevice: the closing event came from a device the account had never used",
    payees: () => `payees: ${i.payees.map((p) => `${p.id} (${p.isNew ? "new" : "paid before"})`).join(", ")}`,
    sequence: () => `sequence: ${i.sequence.join(", ")}`,
  };
  return keys.map((k) => line[k]());
}

/**
 * An approved pattern as its memory (L4): the case, the title, the facts behind the picked indicators, and at the end
 * their values as JSON, which recall reads back (A6). It holds only what the agents could see: no label, no chain.
 */
export function patternText(c: CaseFacts & { keys: IndicatorKey[]; title: string }): string {
  const indicators = Object.fromEntries(c.keys.map((k) => [k, c.indicators[k]]));
  return `[pattern] Approved attack pattern from case ${c.accountId}, closed at ${c.closedAt} (${c.reason}): ${c.title}. `
    + `${factLines(c.indicators, c.keys).join("; ")}. Pattern: ${JSON.stringify({ keys: c.keys, indicators })}`;
}

/**
 * Rules mode's analyst, a fixed template: every measured indicator that sets a case apart from everyday traffic. A
 * browser string counts only when it's rare, and payees only when one is new. With none of those, the sequence stands.
 */
export function templateDraft(c: CaseFacts): Draft {
  const i = c.indicators;
  const apart: Record<IndicatorKey, boolean> = { browser: (i.browser?.share ?? 1) < RARE_UA_SHARE, spray: true, newDevice: true,
    payees: i.payees.some((p) => p.isNew), sequence: false };
  const picked = measuredKeys(i).filter((k) => apart[k]);
  const keys = picked.length ? picked : (["sequence"] as IndicatorKey[]);
  return { keys, title: `Case ${c.accountId}: ${keys.join(", ")}`,
    report: `The template drafted this pattern from every measured indicator that sets the case apart: ${keys.join(", ")}.` };
}

export function analystPrompt(c: CaseFacts): Prompt {
  const system = [
    "You are the analyst agent of Tripwire, which detects account takeovers at a payments app. A case has closed: the account was stopped, or money left it. From the indicators code measured on the case, pick the ones that define a pattern the agents should recognize if this attacker comes back, and write the incident report.",
    "- keys: the indicators that define the pattern, only from those listed. Pick what sets this case apart from customers' everyday activity: a common browser string, a payee the customer paid before, or an everyday sequence such as a login and then a transfer doesn't.",
    "- title: one line that names the pattern.",
    "- report: a short incident report a fraud analyst can check against the indicators: what happened, in order, and why the keys you picked define the pattern.",
    "No agent uses the pattern until an outcome that confirms the attack, or a person, approves it.",
  ].join("\n");
  const user = [`Case ${c.accountId}, closed at ${c.closedAt} by ${c.closedBy} (${c.reason}). Indicators:`, ...factLines(c.indicators)].join("\n");
  const schema = {
    type: "object",
    properties: {
      keys: { type: "array", items: { type: "string", enum: measuredKeys(c.indicators) } },
      title: { type: "string" },
      report: { type: "string" },
    },
    required: ["keys", "title", "report"],
    additionalProperties: false,
  };
  return { system, user, schemaName: "pattern_draft", schema };
}

type Raw = { keys?: unknown; title?: unknown; report?: unknown };
const problem = (ok: boolean, text: string) => (ok ? [] : [text]);
const isText = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";

/** The answer as a draft, or what's wrong with it: keys must be measured, each once, and the title and report written. */
export function checkDraft(json: unknown, c: CaseFacts): { draft?: Draft; problems: string[] } {
  const a = (json ?? {}) as Raw;
  const measured: unknown[] = measuredKeys(c.indicators);
  const keys: unknown[] = Array.isArray(a.keys) ? a.keys : [];
  const problems = [
    ...problem(keys.length > 0, "no keys"),
    ...keys.filter((k) => !measured.includes(k)).map((k) => `key ${String(k)} wasn't measured`),
    ...problem(new Set(keys).size === keys.length, "a key is picked twice"),
    ...problem(isText(a.title), "no title"),
    ...problem(isText(a.report), "no report"),
  ];
  if (problems.length) return { problems };
  return { draft: { keys: keys as IndicatorKey[], title: (a.title as string).trim(), report: (a.report as string).trim() }, problems };
}
