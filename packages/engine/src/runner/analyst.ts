import { analystPrompt, type CaseFacts, checkDraft, type Draft, templateDraft } from "../learning/analyst.js";
import { ConfigError } from "../config.js";
import { overBudget, usedToday } from "../llm/budget.js";
import { isLastingFailure, type LlmClient, type TokenUsage } from "../llm/client.js";
import type { ModelSpec } from "../llm/models.js";

/** What drafting a closed case produced. Without a model's valid draft the template drafts, and `fallback` says why. */
export type AnalystResult = { draft: Draft; model?: string; calls: number; tokens?: TokenUsage; fallback?: string };
export type Analyst = (c: CaseFacts) => Promise<AnalystResult>;

/** Rules mode: the fixed template, with no model call. */
export const templateAnalyst: Analyst = async (c) => ({ draft: templateDraft(c), calls: 0 });

const NONE: TokenUsage = { input: 0, cached: 0, output: 0, total: 0 };
const fitsToday = (model: ModelSpec, tokens: number) => overBudget(model, usedToday(model), { requests: 1, tokens }) === null;
const add = (a: TokenUsage, b: TokenUsage): TokenUsage => ({ input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output, total: a.total + b.total });

/**
 * Asks the analyst's models in order, as the decision agent does: a model out of quota or failing hands over to the
 * next, a bad answer is asked once more, and two bad answers, or no model left, leave the draft to the template.
 */
// shortcut: this hand-over loop is the third copy (runner/review.ts, runner/decider.ts); share one if a fourth comes.
export function llmAnalyst({ client, models, canUse = fitsToday }: {
  client: LlmClient; models: ModelSpec[]; canUse?: (model: ModelSpec, tokens: number) => boolean;
}): Analyst {
  const out = new Map<string, string>(); // model name → why it's out for the rest of the run
  return async (c) => {
    const passing: string[] = []; // models that failed this call only
    const prompt = analystPrompt(c);
    for (const model of models.filter((m) => !out.has(m.name))) {
      if (!canUse(model, Math.ceil((prompt.system.length + prompt.user.length) / 3))) {
        out.set(model.name, "out of today's quota");
        continue;
      }
      try {
        return await askTwice(client, model, c);
      } catch (err) {
        if (err instanceof ConfigError) throw err;
        const why = err instanceof Error ? err.message : String(err);
        if (isLastingFailure(err)) out.set(model.name, why);
        else passing.push(`${model.name}: ${why}`); // asked again on the next case
      }
    }
    return { draft: templateDraft(c), calls: 0, fallback: `no model left (${[...[...out].map(([m, why]) => `${m}: ${why}`), ...passing].join("; ")})` };
  };
}

async function askTwice(client: LlmClient, model: ModelSpec, c: CaseFacts): Promise<AnalystResult> {
  let tokens = NONE;
  let problem = "";
  for (let calls = 1; calls <= 2; calls++) {
    const answer = await client.chat({ model, ...analystPrompt(c) });
    tokens = add(tokens, answer.usage);
    const checked = answer.json === undefined ? { problems: [`the answer isn't JSON (finish reason: ${answer.finishReason})`] } : checkDraft(answer.json, c);
    if (checked.draft) return { draft: checked.draft, model: model.name, calls, tokens };
    problem = checked.problems[0]!;
  }
  return { draft: templateDraft(c), calls: 2, tokens, fallback: `${model.name}: invalid answer twice: ${problem}` };
}
