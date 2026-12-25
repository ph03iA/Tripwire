// The desk's slices through the page models: seed 42's attacks and look-alikes, played into a live engine in memory.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { generate } from "../../../engine/src/generator/generate";
import type { Act } from "../../../engine/src/runner/engine";
import { worldAround } from "../../../engine/src/runner/replay";
import { liveEngine } from "../../../engine/src/live/service";
import { openStore } from "../../../engine/src/store/store";
import { accountView } from "../model/account";
import { decisionAnatomy, recoveryNote } from "../model/anatomy";
import { feedRows } from "../model/feed";
import { standingOf } from "../model/patterns";
import { parseRoute } from "../route";
import { asRun } from "./api";
import { to } from "./parts";

const { labels, accounts, ...stream } = generate(42);
const label = new Map(labels.map((l) => [l.eventId, l]));
const events = stream.events.filter((e) => label.get(e.id)!.scenario !== "normal");
const store = await openStore();
after(() => store.close());
const service = await liveEngine(store, { mode: "enforce" });
for (const a of accounts) await service.account(a);
const world = worldAround({ ...service, handle: async (e) => (await service.handle(e)).answer }, (id) => label.get(id)!);
for (const e of events) await world.play(e);
await world.reportLosses(Infinity);
const journal = await service.journal();

const home = async () => asRun(await service.read((desk) => desk.home()));
const event = async (id: string) => asRun((await service.read((desk) => desk.event(id)))!);
const account = async (id: string) => asRun((await service.read((desk) => desk.account(id)))!);
const act = (what: Partial<Act>) => service.act({ by: "asha", at: "2026-12-25T09:00:00.000Z", reason: "seen it", ...what } as Act);

test("P5: a decision's page has every signal behind it, and the case whose pattern it matched, without a Meko memory", async () => {
  let matched = 0;
  for (const d of journal.decisions.filter((x) => x.action !== "ALLOW")) {
    const a = decisionAnatomy(await event(d.eventId), d.eventId)!;
    assert.deepEqual([a.decision, a.used.length], [d, d.signalsUsed.length], d.eventId);
    if (!d.signalsUsed.some((s) => s.includes("pattern"))) continue;
    matched++;
    assert.ok(a.pattern && a.pattern.memoryId === undefined, `${d.eventId}: the pattern it matched`);
    assert.ok(d.reasoning.includes(`case ${a.pattern.case.accountId}`), `${d.eventId}: the one its reasoning names`);
  }
  assert.ok(matched > 0);
});

test("P5: the home page lists the latest codes, blocks and refusals, newest first, and no ground truth is known", async () => {
  const run = await home();
  const { rows } = feedRows(run, run.end, { action: "flagged" }, 100);
  assert.deepEqual(rows.map((r) => r.event.ts), rows.map((r) => r.event.ts).sort().reverse());
  const flagged = [...journal.decisions.filter((d) => d.action !== "ALLOW"), ...journal.denied].map((r) => r.eventId);
  assert.ok(flagged.length <= 100, "all of seed 42's fit");
  assert.deepEqual(new Set(rows.map((r) => r.event.id)), new Set(flagged));
  assert.ok(rows.every((r) => r.label === undefined));
});

test("P5: an account's page shows its own events and case, and where its pattern stands whoever moved it there", async () => {
  const { accountId } = journal.cases!.find((k) => k.status === "draft")!;
  const standing = async () => standingOf((await account(accountId)).caseOf.get(accountId)!);
  assert.equal(await standing(), undefined);
  await act({ do: "approve", accountId });
  assert.equal((await standing())!.word, "Proven");
  await act({ do: "retire", accountId });
  assert.deepEqual(await standing(), { word: "Retired", note: "a person took it out of use, so it matches nothing now" });
  for (const k of journal.cases!) {
    const view = accountView(await account(k.accountId), k.accountId)!;
    assert.ok(view.rows.length > 0 && view.rows.every((r) => r.event.accountId === k.accountId), k.accountId);
    assert.ok(view.rows.some((r) => r.event.id === k.closedBy), `${k.accountId}: with the event that closed its case`);
  }
});

test("P5: a device that failed its code and passes the one a reviewer gave it cleared a stop, not a block, and its pattern is gone", async () => {
  const e = events.filter((x) => x.kind === "login").find((x) => journal.decisions.some((d) => d.eventId === x.id && d.outcome === "failed"))!;
  await act({ do: "reopen", deviceId: e.deviceId });
  const back = { ...e, id: "evt_back", ts: "2026-11-20T09:00:00.000Z" };
  assert.equal((await service.handle(back)).answer, "STEP_UP", "a code at the door");
  const waiting = await home();
  assert.deepEqual([[...waiting.waiting!], feedRows(waiting, waiting.end, { action: "flagged" }, 1).rows[0]!.waiting], [["evt_back"], true], "newest on the home page until it's answered");
  await service.resolve("evt_back", true);
  const run = await account(e.accountId);
  assert.equal(recoveryNote(run.decision.get(e.id)!), "passed at evt_back: the stop was a mistake");
  assert.equal(standingOf(run.caseOf.get(e.accountId)!)!.note, "the stop it came from was a mistake, so it matches nothing now");
});

test("P5: the pages' own links lead back to the desk's pages", () => {
  assert.deepEqual(parseRoute(to({ name: "account", accountId: "acc_1" })), { runId: "live", page: { name: "account", accountId: "acc_1" } });
});
