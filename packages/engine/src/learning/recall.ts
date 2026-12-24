import { RARE_UA_SHARE } from "../agents/device.js";
import { OWNER } from "../agents/index.js";
import { isGuarded } from "../agents/types.js";
import type { AgentName, TripwireEvent } from "../types.js";
import { endsIn, type IndicatorKey, type Known, matchesLogin, matchesPayee, matchesSequence, type Pattern, stepOf } from "./indicators.js";

/** How approved patterns come back (PRD A6), by the indicator that finds one again: which agent looks, what it asks Meko, and code's check. */
export type PatternRecall = {
  key: IndicatorKey;
  agent(e: TripwireEvent): AgentName;
  /** The search to make at an event, given the approved patterns with this indicator (`held`); none when it couldn't match any, so no search is wasted. */
  query(e: TripwireEvent, held: Pattern[], known: Known): string | undefined;
  /** Whether a pattern Meko returned matches, on what's visible at the event. */
  matches(p: Pattern, e: TripwireEvent, seen: TripwireEvent[], known: Known): boolean;
};

/** In the order they're asked at an event: the first kind that matches is the event's match. */
export const RECALLS: PatternRecall[] = [
  {
    key: "browser",
    agent: () => "device",
    query: (e, _held, known) => (e.kind === "login" && e.success && known.share(e.userAgent) < RARE_UA_SHARE // where device.rare-ua fires
      ? `approved attack pattern: browser "${e.userAgent}", with failed logins on many accounts` : undefined),
    matches: matchesLogin,
  },
  {
    key: "payees",
    agent: () => "txn",
    query: (e) => (e.kind === "transaction" && e.payeeIsNew ? `approved attack pattern: payment to the new payee "${e.payeeId}"` : undefined),
    matches: matchesPayee,
  },
  {
    key: "sequence",
    agent: (e) => OWNER[e.kind]!, // every payment and credential change has an owner
    query: (e, held) => (isGuarded(e) && held.some((p) => endsIn(p, e)) ? `approved attack pattern: sequence ending in "${stepOf(e)}"` : undefined),
    matches: matchesSequence,
  },
];
