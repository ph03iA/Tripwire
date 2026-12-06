import assert from "node:assert/strict";
import { test } from "node:test";
import { type CaseFacts, templateDraft } from "../learning/analyst.js";
import { ConfigError } from "../config.js";
import { type ChatRequest, LlmError, type LlmClient } from "../llm/client.js";
import { DECISION_MODELS, modelNamed } from "../llm/models.js";
import { llmAnalyst } from "./analyst.js";

const c: CaseFacts = { accountId: "acc_1", closedBy: "evt_9", closedAt: "2026-11-05T10:00:00.000Z", reason: "stopped",
  indicators: { browser: { userAgent: "rare", share: 0.01 }, newDevice: true, payees: [], sequence: ["failed login", "login"] } };
const models = DECISION_MODELS.map(modelNamed);
const usage = { input: 100, cached: 0, output: 10, total: 110 };
const answer = (over: Record<string, unknown> = {}) => ({ keys: ["browser", "newDevice"], title: "Rare browser, new device", report: "A login.", ...over });

function scripted(answers: Record<string, (unknown | Error)[]>) {
  const asked: ChatRequest[] = [];
  const client: LlmClient = {
    chat: async (req) => {
      asked.push(req);
      const next = answers[req.model.name]?.shift();
      if (next instanceof Error) throw next;
      return { json: next, text: JSON.stringify(next), finishReason: "stop", usage, ms: 1, attempts: 1, rateLimited: 0 };
    },
  };
  return { client, asked };
}

test("a valid draft is used, with the model that drafted it", async () => {
  const { client } = scripted({ "gemini/3.1-flash-lite": [answer()] });
  const r = await llmAnalyst({ client, models, canUse: () => true })(c);
  assert.deepEqual([r.draft.keys, r.model, r.calls, r.fallback], [["browser", "newDevice"], "gemini/3.1-flash-lite", 1, undefined]);
});

test("two bad answers leave the draft to the template; a failing model hands over; with no model left, the template drafts", async () => {
  const bad = await llmAnalyst({ client: scripted({ "gemini/3.1-flash-lite": [answer({ keys: ["spray"] }), answer({ title: "" })] }).client, models,
    canUse: () => true })(c);
  assert.deepEqual([bad.draft, bad.model, bad.calls], [templateDraft(c), undefined, 2]);
  assert.equal(bad.fallback, "gemini/3.1-flash-lite: invalid answer twice: no title");

  // A passing failure (a 5xx) hands only that case over; a lasting one (a 429 the client couldn't wait out) keeps the model out.
  const { client, asked } = scripted({ "gemini/3.1-flash-lite": [new LlmError("down", 503), new LlmError("quota", 429)], "groq/gpt-oss-120b": [answer(), answer()] });
  const analyst = llmAnalyst({ client, models, canUse: () => true });
  assert.equal((await analyst(c)).model, "groq/gpt-oss-120b");
  assert.equal((await analyst(c)).model, "groq/gpt-oss-120b");
  assert.equal((await analyst(c)).fallback, "groq/gpt-oss-120b: invalid answer twice: the answer isn't JSON (finish reason: stop)");
  assert.deepEqual(asked.map((r) => r.model.name), ["gemini/3.1-flash-lite", "groq/gpt-oss-120b", "gemini/3.1-flash-lite", "groq/gpt-oss-120b",
    "groq/gpt-oss-120b", "groq/gpt-oss-120b"]);

  const none = await llmAnalyst({ client: scripted({}).client, models, canUse: () => false })(c);
  assert.deepEqual([none.draft, none.calls], [templateDraft(c), 0]);
  assert.match(none.fallback!, /^no model left \(gemini\/3\.1-flash-lite: out of today's quota; /);
  const broken = scripted({ "gemini/3.1-flash-lite": [new ConfigError("GEMINI_API_KEY is missing")] });
  await assert.rejects(llmAnalyst({ client: broken.client, models, canUse: () => true })(c), ConfigError, "a missing key fails the run");
});
