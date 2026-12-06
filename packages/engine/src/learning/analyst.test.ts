import assert from "node:assert/strict";
import { test } from "node:test";
import { type Indicators, measuredKeys } from "./indicators.js";
import { analystPrompt, type CaseFacts, checkDraft, templateDraft } from "./analyst.js";

// What code measured on seed 42's s1 case, closed at its email change (the replay's learning test checks the real one).
const s1: CaseFacts = { accountId: "acc_0014", closedBy: "evt_000482", closedAt: "2026-11-03T21:10:35.000Z", reason: "stopped",
  indicators: { browser: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) rare", share: 0.013 }, spray: { accounts: 16, failedLogins: 38, medianGapS: 41, minutes: 25 },
    newDevice: false, payees: [], sequence: ["failed login", "failed login", "login", "email change"] } };
const facts = (indicators: Indicators): CaseFacts => ({ ...s1, indicators });
const common = { userAgent: "common", share: 0.3 };

test("the template drafts s1's case on the rare browser and the spray, and leaves the sequence to the report", () => {
  const draft = templateDraft(s1);
  assert.deepEqual(draft.keys, ["browser", "spray"]);
  assert.ok(draft.title && draft.report);
});

test("the template counts a browser only when it's rare and payees only when one is new; with nothing apart, the sequence stands", () => {
  const paid = facts({ browser: common, newDevice: false, payees: [{ id: "pay_1", isNew: false }], sequence: ["login", "transfer"] });
  assert.deepEqual(templateDraft(paid).keys, ["sequence"]);
  const ring = facts({ browser: common, newDevice: true, payees: [{ id: "pay_1", isNew: false }, { id: "pay_2", isNew: true }], sequence: ["login", "transfer to a new payee"] });
  assert.deepEqual(templateDraft(ring).keys, ["newDevice", "payees"]);
});

test("the model is offered only the measured keys, each with its measured value", () => {
  const prompt = analystPrompt(s1);
  assert.deepEqual((prompt.schema as { properties: { keys: { items: { enum: string[] } } } }).properties.keys.items.enum, measuredKeys(s1.indicators));
  assert.deepEqual(measuredKeys(s1.indicators), ["browser", "spray", "sequence"]);
  assert.match(prompt.user, /^spray: \d+ failed logins with that browser string on 16 accounts/m);
  assert.doesNotMatch(prompt.user, /newDevice|payees/, "nothing unmeasured is listed");
});

test("code accepts a draft only on measured keys, each once, with a title and a report", () => {
  const ok = { keys: ["spray", "browser"], title: " Spray from a rare browser ", report: "Failed logins on 16 accounts, then a login." };
  assert.deepEqual(checkDraft(ok, s1).draft, { keys: ["spray", "browser"], title: "Spray from a rare browser", report: ok.report });
  const problems = (answer: unknown) => checkDraft(answer, s1).problems;
  assert.deepEqual(problems({ ...ok, keys: ["browser", "payees"] }), ["key payees wasn't measured"]);
  assert.deepEqual(problems({ ...ok, keys: ["browser", "browser"] }), ["a key is picked twice"]);
  assert.deepEqual(problems({ ...ok, keys: [] }), ["no keys"]);
  assert.deepEqual(problems({ keys: ["spray"], title: "", report: 3 }), ["no title", "no report"]);
  assert.deepEqual(problems(null), ["no keys", "no title", "no report"]);
});
