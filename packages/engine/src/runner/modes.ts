import type { Action } from "../agents/decision.js";
import type { TripwireEvent } from "../types.js";

/**
 * How much Tripwire does about what it decides (PRD P4), from the first day beside real customers to the last: `shadow`
 * only writes it down, `step-up` asks for codes and blocks nobody, and `enforce` does both.
 */
export const MODES = ["shadow", "step-up", "enforce"] as const;
export type Mode = (typeof MODES)[number];

/**
 * What the app is told to do about an action. A failed login never gets a code: the password check has refused it
 * already, and a code would only let whoever is guessing send the owner one text after another.
 */
export function inMode(action: Action, e: TripwireEvent, mode: Mode): Action {
  if (mode === "shadow" || action === "ALLOW") return "ALLOW";
  if (mode === "enforce" && action === "BLOCK") return "BLOCK";
  return e.kind === "login" && !e.success ? "ALLOW" : "STEP_UP";
}
