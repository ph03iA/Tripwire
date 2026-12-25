import type { Weighed } from "../agents/decision.js";
import { isAiSignal } from "../agents/review.js";
import type { RiskSignal } from "../types.js";

/** What a boost adds to a rule's score: enough to turn an ALLOW into a code, while a BLOCK never counts it (`capAction`). */
export const BOOST = 0.2;

/** A rule boosted after a loss it saw and let through (PRD L7), until an owner passes a code the boost asked for. */
export type Boost = { ruleId: string; lossId: string; at: string; undoneBy?: string };
export type Boosts = {
  /** A reported loss boosts each rule with a signal on its events. A learned pattern's match and a model's signal aren't rules. */
  add(lossId: string, at: string, signals: RiskSignal[]): void;
  /** A signal as a decision weighs it. */
  weigh(s: RiskSignal): Weighed;
  /** An owner passed the code these rules' boosts asked for: the rules are back at their own scores. */
  undo(ruleIds: string[], eventId: string): void;
};
/** A run that doesn't learn boosts nothing. */
export const noBoosts: Boosts = { add: () => {}, weigh: (s) => s, undo: () => {} };

/** A learning run's boosts (L7), by loss and rule. They're held in the run and its record, and never saved as memories (R8). */
export function ruleBoosts(boosts: Map<string, Boost>, progress?: (line: string) => void): Boosts {
  const active = (ruleId: string) => [...boosts.values()].some((b) => b.ruleId === ruleId && !b.undoneBy);
  return {
    add(lossId, at, signals) {
      const saw = new Set(signals.filter((s) => !isAiSignal(s) && s.type !== "pattern_match").map((s) => s.ruleId));
      const rules = [...saw].filter((ruleId) => !active(ruleId));
      for (const ruleId of rules) boosts.set(`${lossId}/${ruleId}`, { ruleId, lossId, at });
      progress?.(`loss reported for ${lossId}: ${rules.length ? `boosted ${rules.join(", ")}` : "no rule to boost"}`);
    },
    weigh: (s) => (active(s.ruleId) ? { ...s, score: Math.min(1, Math.round((s.score + BOOST) * 100) / 100), base: s.score } : s),
    undo(ruleIds, eventId) {
      for (const [id, b] of boosts) if (!b.undoneBy && ruleIds.includes(b.ruleId)) boosts.set(id, { ...b, undoneBy: eventId });
      if (ruleIds.length) progress?.(`the boost of ${ruleIds.join(", ")} is undone: the code at ${eventId} was passed`);
    },
  };
}
