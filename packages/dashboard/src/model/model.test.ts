// The view models on a dry learning run of seed 42, built here as the engine's replay tests build it: run records are
// git-ignored, and a dry run calls no Meko.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCK_AT as ENGINE_BLOCK_AT, CAP_REASON, FLOOR_REASON, STEP_UP_AT as ENGINE_STEP_UP_AT } from "../../../engine/src/agents/decision";
import { generate } from "../../../engine/src/generator/generate";
import { HELD_OUT as ENGINE_HELD_OUT } from "../../../engine/src/evaluation/results";
import { dryDocuments, dryMeko } from "../../../engine/src/meko/dry";
import { replayStream } from "../../../engine/src/runner/replay";
import { defaultRun, reviewCase } from "../data";
import type { RunSummary, TripwireEvent } from "../engine";
import { accountView } from "./account";
import { decisionAnatomy, POLICY_TEXT, recoveryNote, riskSegments, splitQuote, traceUrl } from "./anatomy";
import { chains } from "./chains";
import { agentScores, chapters, feedRows, newestAlert, rowOf, ticks } from "./feed";
import { field } from "./field";
import { detailLabel, fmtDate, fmtInr, fmtTime, HELD_OUT, kindLabel, runLabel } from "./format";
import { chainDiff, chainPairs, COSTS, difference, latency, MEASURES, mekoUse, offBaseline, pairOf, percentile, sidesOf } from "./metrics";
import { actionCounts, agentStats, BLOCK_AT, featuredDecision, mekoStats, runFacts, STEP_UP_AT } from "./overview";
import { approver, onEvidence, patternBook, reviewable, standingOf } from "./patterns";
import { repeatStories } from "./repeat";
import { eventsUpTo, indexRun } from "./run";
import { keyStep, stackRows, tickLabel, timeTicks } from "./timeline";

const stream = { seed: 42, ...generate(42) };
const record = await replayStream(stream, { mode: "dry", mcp: dryMeko(), datapacks: { signals: "dry-signals", patterns: "dry-patterns" },
  documents: dryDocuments(), wait: async () => {}, learning: { datapackName: "dry-patterns" } });
const run = indexRun({ record, stream });
const offRecord = await replayStream(stream); // Meko off: the pair the metrics page compares with
const offRun = indexRun({ record: offRecord, stream });

const victimEvent = (chainId: string, step: number) =>
  stream.labels.filter((l) => l.chainId === chainId && l.role === "victim" && l.step === step).map((l) => run.event.get(l.eventId)!)[0]!;
const s5Login = victimEvent("s5", 2).id;
const [s1Victim, s5Victim] = [victimEvent("s1", 1).accountId, victimEvent("s5", 1).accountId];

test("the index: events in time order, and the playhead's place found by time", () => {
  assert.equal(run.events.length, stream.events.length);
  assert.ok(run.times.every((t, i) => i === 0 || run.times[i - 1]! <= t));
  assert.deepEqual([eventsUpTo(run, run.start - 1), eventsUpTo(run, run.start), eventsUpTo(run, run.end)], [0, 1, run.events.length]);
});

test("the feed (U1): newest first; flagged is STEP-UP, BLOCK or refused at the door; an agent filter keeps that agent's events", () => {
  const all = feedRows(run, run.end, { action: "all" });
  assert.equal(all.total, run.events.length);
  assert.ok(all.rows.length === 50 && all.rows[0]!.event.ts >= all.rows[49]!.event.ts);
  const flagged = feedRows(run, run.end, { action: "flagged" }, Infinity);
  const expected = [...record.decisions.filter((d) => d.action !== "ALLOW").map((d) => d.eventId), ...record.denied.map((d) => d.eventId)];
  assert.deepEqual(new Set(flagged.rows.map((r) => r.event.id)), new Set(expected));
  const device = feedRows(run, run.end, { action: "all", agent: "device" }, Infinity);
  assert.ok(device.total > 0 && device.rows.every((r) => r.findings.some((f) => f.agent === "device")));
  assert.equal(feedRows(run, run.start - 1, { action: "all" }).total, 0);
  assert.equal(ticks(run).length, record.decisions.length + record.denied.length);
  const alert = newestAlert(ticks(run), run.start - 1, run.end)!; // what playback announces: the newest STEP-UP, BLOCK or refusal
  assert.ok(alert.action !== "ALLOW" && ticks(run).every((k) => k.action === "ALLOW" || k.t <= alert.t));
  assert.equal(newestAlert(ticks(run), alert.t, run.end), undefined);
  const scores = agentScores(run, rowOf(run, run.event.get(s5Login)!)); // one chip per agent, its strongest finding
  assert.deepEqual(scores.map((s) => s.agent), [...new Set(scores.map((s) => s.agent))]);
  assert.ok(scores.some((s) => s.agent === "device" && s.type === "pattern_match" && s.shared));
});

test("U6: the chapters are each chain's stop or takeover and the approval of s1's pattern, in time order, and s5's stop names s1's", () => {
  const all = chapters(run);
  assert.ok(all.every((c, i) => i === 0 || all[i - 1]!.t <= c.t));
  assert.equal(all.filter((c) => c.kind !== "APPROVED").length, record.metrics!.chains.length);
  const at = (title: string) => all.findIndex((c) => c.title === title);
  const [s1, approved, s5] = [at("s1 stopped · phase 3 of 4"), at("s1's pattern approved"), at("s5 stopped · phase 2 of 4, by s1's pattern")];
  assert.ok(s1 >= 0 && s1 < approved && approved < s5, all.map((c) => c.title).join("\n"));
  assert.deepEqual(all.filter((c) => c.kind === "APPROVED").map((c) => c.title), ["s1's pattern approved"]); // the one pattern a later login matched
  assert.deepEqual([all[s5]!.eventId, all[s5]!.kind, all[s5]!.t], [s5Login, "STEP_UP", Date.parse(run.event.get(s5Login)!.ts)]);
  assert.ok(all.filter((c) => c.kind === "TAKEN").every((c) => c.eventId && c.title.includes(" taken · phase ")));
  const off = chapters(offRun); // Meko off: no pattern, and s1 and s5 both stopped at their payout
  assert.ok(off.every((c) => c.kind !== "APPROVED") && off.length === offRecord.metrics!.chains.length);
  assert.ok(off.some((c) => c.title === "s1 stopped · phase 4 of 4") && off.some((c) => c.title === "s5 stopped · phase 4 of 4"));
  assert.equal(off.filter((c) => c.kind === "TAKEN").length, offRecord.metrics!.chains.filter((c) => !c.prevented).length);
});

test("U3, L7: s5's login gets a code on a pattern_match whose pattern came from s1's case, and its risk adds up from its two signals, one of them boosted", () => {
  assert.equal(rowOf(run, run.event.get(s5Login)!).decision?.action, "STEP_UP");
  const a = decisionAnatomy(run, s5Login)!;
  assert.ok(a.decision.signalsUsed.includes(`${s5Login}/device.pattern-probation`));
  assert.deepEqual(a.used.map((s) => [s.type, s.score, s.base]), [["pattern_match", 0.9, undefined], ["new_device", 0.6, 0.4]]);
  assert.deepEqual([a.pattern?.case.accountId, a.pattern?.memoryId], [s1Victim, run.caseOf.get(s1Victim)!.review!.memoryId]);
  assert.deepEqual([a.combined, a.policyRule, a.modelDecided], [a.decision.risk, "policy.probation-cap", false]);
  assert.equal(decisionAnatomy(run, "evt_nope"), undefined);
});

test("U3: a BLOCK says what its device's recovery code proved, once the device came back (R2)", () => {
  const notes = record.decisions.filter((d) => d.action === "BLOCK").map((d) => [d.accountId, recoveryNote(d)]);
  assert.deepEqual(notes, [["acc_0081", "failed at evt_000797: the block was right"], ["acc_0066", undefined]]);
  const block = record.decisions.find((d) => d.action === "BLOCK")!;
  assert.equal(recoveryNote({ ...block, recovery: { eventId: "evt_1", passed: true } }), "passed at evt_1: the block was a mistake");
});

test("U3: every decision's signals run end to end from 0 to its risk", () => {
  for (const d of record.decisions) {
    const a = decisionAnatomy(run, d.eventId)!;
    assert.ok(Math.abs(a.combined - d.risk) < 1e-6, `${d.eventId}: ${a.combined} ≠ ${d.risk}`);
    a.used.forEach((s, i) => assert.equal(s.from, i === 0 ? 0 : a.used[i - 1]!.to, d.eventId));
  }
  assert.deepEqual(riskSegments([0.9, 0.4]).map((s) => [s.from, Number(s.to.toFixed(6))]), [[0, 0.9], [0.9, 0.94]]);
});

test("U3 in words: each policy rule as the engine's reasoning words it, a live passage apart from its section, and the trace link", () => {
  for (const d of record.decisions.filter((x) => x.signalsUsed.length > 0)) {
    const rule = d.rulesApplied.at(-1)!;
    assert.ok(d.reasoning.includes(POLICY_TEXT[rule]!), `${d.eventId}: ${rule}`);
  }
  for (const [cap, text] of Object.entries(CAP_REASON)) assert.equal(POLICY_TEXT[`policy.${cap}-cap`], text.trim());
  assert.equal(POLICY_TEXT["policy.block-floor"], FLOOR_REASON.trim());
  assert.deepEqual(splitQuote("Section: Step-up policy > Actions by risk\n\nBLOCK at 0.8."),{ section: "Step-up policy > Actions by risk", body: "BLOCK at 0.8." });
  assert.deepEqual(splitQuote("(dry run) a passage"), { body: "(dry run) a passage" });
  assert.equal(traceUrl("https://portal.example/observe?project=p1", "abc"), "https://portal.example/observe?project=p1&session=abc");
  assert.equal(traceUrl(undefined, "abc"), undefined);
  assert.equal(traceUrl("not a url", "abc"), undefined);
});

test("chains: a prevented chain stops at the victim's first refused event, in the phase the metrics name; with learning, s5 stops at its login", () => {
  const cs = chains(run);
  assert.deepEqual(cs.map((c) => c.chainId), record.metrics!.chains.map((c) => c.chainId));
  for (const c of cs.filter((x) => x.result.prevented)) {
    assert.equal(run.label.get(c.stopEventId!)?.step, c.result.stoppedAt, c.chainId);
    assert.equal(c.steps.find((s) => s.state === "stopped")?.step, c.result.stoppedAt, c.chainId);
  }
  const s5 = cs.find((c) => c.chainId === "s5")!;
  assert.deepEqual([s5.victim, s5.stopEventId, s5.steps.map((s) => s.state)], [s5Victim, s5Login, ["through", "stopped", "refused", "refused"]]);
  const s1 = cs.find((c) => c.chainId === "s1")!;
  assert.deepEqual(s1.steps.map((s) => s.label), ["failed login ×2", "login", "email change", "payout"]);
  assert.deepEqual([s1.steps[0]!.probes, s1.steps[0]!.probeAccounts], [36, 15]);
  for (const c of cs.filter((x) => !x.result.prevented)) assert.equal(c.steps.at(-1)!.state, "taken", c.chainId);
});

test("U2: an account's view puts its events on one axis, with the four agents' lanes, its decisions and the planted steps apart", () => {
  const v = accountView(run, s5Victim)!;
  assert.deepEqual(v.lanes.map((l) => l.agent), ["login", "device", "txn", "support"]);
  const marked = [...v.lanes.flatMap((l) => l.marks), ...v.decisions, ...v.refused, ...v.truth].map((m) => m.t);
  assert.ok(v.domain[0] < Math.min(...marked) && v.domain[1] > Math.max(...marked));
  assert.ok(v.domain[1] - v.domain[0] < 2 * 3_600_000, "the axis spans the attack's half hour, not the customer's two weeks");
  assert.deepEqual(v.chains, ["s5"]);
  assert.ok(v.truth.some((m) => m.eventId === s5Login && m.step === 2 && m.role === "victim"));
  assert.ok(v.decisions.some((d) => d.eventId === s5Login && d.action === "STEP_UP" && d.outcome === "failed"));
  assert.ok(v.lanes[1]!.marks.some((m) => m.eventId === s5Login && m.type === "pattern_match" && m.shared && m.memoryId));
  assert.equal(accountView(run, "acc_nope"), undefined);
});

test("the axis and the playhead: round UTC ticks at the smallest step that fits, and keys that stay inside the run", () => {
  const from = Date.UTC(2026, 10, 10, 21, 2, 30);
  assert.deepEqual(timeTicks(from, from + 3_600_000).map(tickLabel), ["21:10", "21:20", "21:30", "21:40", "21:50", "22:00"]);
  const days = timeTicks(run.start, run.end, 20);
  assert.ok(days.length >= 13 && days.every((t) => t % 86_400_000 === 0) && tickLabel(days[0]!) === fmtDate(days[0]!));
  assert.equal(keyStep(run, run.start, "ArrowLeft", false), run.start);
  assert.equal(keyStep(run, run.start, "ArrowRight", true), run.start + 86_400_000);
  assert.equal(keyStep(run, run.start, "End", false), run.end);
  assert.equal(keyStep(run, run.start, "a", false), undefined);
  assert.deepEqual(stackRows([0, 20, 30, 32, 60], 13), [0, 0, 1, 2, 0], "a mark closer than 13 px to each row's newest takes the next row");
});

test("A6: the repeat attacker, from s1's case to s5's login; no customer's login with the same browser matched", () => {
  const stories = repeatStories(run);
  assert.equal(stories.length, 1);
  const [story] = stories;
  assert.deepEqual([story!.source.accountId, story!.stop?.eventId, story!.match.event.id], [s1Victim, story!.source.closedBy, s5Login]);
  assert.ok(story!.decoys && story!.decoys.logins > 0 && story!.decoys.matched === 0, JSON.stringify(story!.decoys));
});

test("U4, L6: the drafts wait for a person, and s1's pattern lists s5's login, whose failed code proved it, as where it was used", () => {
  const book = patternBook(run)!;
  assert.equal(book.drafts.length + book.approved.length + book.rejected.length, record.cases!.length);
  assert.ok(book.drafts.every((k) => k.status === "draft") && book.rejected.every((k) => k.status === "rejected"));
  assert.ok(book.drafts.length > 0 && book.drafts.every((k) => k.waits), "a BLOCK's case waits for a person, and says why");
  const s1 = book.approved.find((p) => p.case.accountId === s1Victim)!;
  assert.deepEqual([s1.memoryId, s1.matches.map((m) => [m.event.id, m.decision?.action])], [s1.case.review!.memoryId, [[s5Login, "STEP_UP"]]]);
  assert.deepEqual([approver(s1.case), onEvidence(s1.case)], ["Tripwire", `, from evidence: code failed at ${s1.case.closedBy}`]);
  assert.deepEqual([standingOf(s1.case)?.word, standingOf(s1.case)?.eventId], ["Proven", s5Login]);
  const before = { ...s1.case, standing: undefined, provenBy: undefined, review: { ...s1.case.review!, by: "simulated analyst", reason: "a confirmed attack" } };
  assert.deepEqual([approver(before), onEvidence(before), standingOf(before)], ["Simulated analyst", "", undefined], "a record from before Tripwire approved its own");
  assert.ok(s1.matches.length <= s1.returned && s1.returned <= book.searches, JSON.stringify([s1.returned, book.searches]));
  assert.equal(s1.decoys?.matched, 0);
  assert.equal(patternBook({ ...run, record: { ...record, learning: undefined, cases: undefined } }), undefined);
});

test("L7: the patterns page lists the rule a loss boosted, the account that lost the money, and the code that undid it", () => {
  assert.deepEqual(patternBook(run)!.boosts, [{ ...record.boosts![0]!, accountId: victimEvent("s4-1", 2).accountId }]);
  assert.equal(run.decision.get(record.boosts![0]!.undoneBy!)?.outcome, "passed", "linked to the decision that asked for the code");
  assert.equal(patternBook({ ...run, record: { ...record, boosts: undefined } })!.boosts, undefined, "a record from before boosts says nothing about them");
});

test("L3: only a live learning run's drafts can be reviewed; a review goes as JSON, and a refusal comes back in the server's words", async () => {
  assert.deepEqual([reviewable(record), reviewable({ meko: "on", learning: record.learning }), reviewable({ meko: "on" })], [false, true, false]);
  const sent: { url: string; init?: RequestInit }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify({ error: "only a live learning run's drafts can be reviewed in Meko" }), { status: 409 });
  }) as typeof fetch;
  try {
    await assert.rejects(reviewCase("42 dry", "acc_0129", { approve: true, reason: "seen it" }), { message: "only a live learning run's drafts can be reviewed in Meko (409)" });
  } finally {
    globalThis.fetch = real;
  }
  const [{ url, init }] = sent as [(typeof sent)[number]];
  assert.equal(url, "api/runs/42%20dry/cases/acc_0129/review");
  assert.deepEqual([init?.method, new Headers(init?.headers).get("content-type"), JSON.parse(String(init?.body))], ["POST", "application/json", { approve: true, reason: "seen it" }]);
});

test("labels: an event in a few words, its details, and times in UTC", () => {
  const sample = (kind: TripwireEvent["kind"]) => stream.events.find((e) => e.kind === kind)!;
  const failed = stream.events.find((e) => e.kind === "login" && !e.success)!;
  assert.deepEqual([kindLabel(failed), kindLabel(sample("password_reset")), kindLabel(victimEvent("s1", 4))], ["failed login", "password reset", "payout"]);
  assert.match(detailLabel(victimEvent("s1", 4)), /^₹[\d,]+/);
  assert.deepEqual([fmtInr(4_739_900), fmtTime("2026-11-10T21:33:31.000Z")], ["₹47,399", "Nov 10 · 21:33"]);
});

test("the run a bare link opens: the newest finished learning run, else the newest finished run", () => {
  const r = (runId: string, status: "ok" | "failed", learning: boolean) => ({ runId, status, learning }) as RunSummary;
  assert.equal(defaultRun([r("c", "failed", true), r("b", "ok", false), r("a", "ok", true)])?.runId, "a");
  assert.equal(defaultRun([r("c", "failed", true), r("b", "ok", false)])?.runId, "b");
  assert.equal(defaultRun([r("c", "failed", true)])?.runId, "c");
  assert.equal(defaultRun([]), undefined);
  const heldOut = { ...r("d", "ok", true), seed: 105 };
  assert.equal(defaultRun([heldOut, r("a", "ok", false)])?.runId, "a", "a held-out stream's run is for the results");
  assert.equal(defaultRun([heldOut])?.runId, "d");
});

test("the hero's field: every cell inside the grid and one per place, a wire where each chain was stopped, and s5's login drawn as a stop", () => {
  const [cols, rows] = [120, 40];
  const { cells, wires } = field(run, cols, rows);
  assert.ok(cells.every((c) => c.col >= 0 && c.col < cols && c.row >= 0 && c.row < rows));
  assert.equal(new Set(cells.map((c) => c.row * cols + c.col)).size, cells.length);
  assert.equal(wires.length, record.metrics!.prevented);
  const s5 = wires.find((w) => w.chainId === "s5")!;
  assert.equal(cells.find((c) => c.col === s5.col && c.row === s5.row)?.tone, "stop");
});

test("the homepage's numbers: the engine's policy lines, every shared signal counted once, and s5's BLOCK featured", () => {
  assert.deepEqual([BLOCK_AT, STEP_UP_AT], [ENGINE_BLOCK_AT, ENGINE_STEP_UP_AT]);
  assert.equal(agentStats(run).reduce((n, a) => n + a.shared, 0), record.signals.length);
  assert.equal(Object.values(actionCounts(run)).reduce((n, c) => n + c, 0), record.decisions.length);
  assert.deepEqual(mekoStats(run), { memories: record.signals.filter((x) => x.memoryId).length, searches: record.retrievals!.length,
    patterns: record.cases!.filter((k) => k.status === "approved").length });
  assert.equal(featuredDecision(run, repeatStories(run)[0])?.eventId, s5Login);
  assert.equal(featuredDecision(run)?.risk, Math.max(...record.decisions.filter((d) => d.action === "BLOCK").map((d) => d.risk)));
  const m = record.metrics!;
  assert.ok(runFacts(run).includes(`${m.prevented} of ${m.chains.length} attack chains stopped`));
  assert.equal(runFacts(run).at(-1), "$0 to run");
});

test("G5: each chain is compared with the OFF run of the same seed and agents; an OFF run has nothing to compare with", () => {
  const off = (seed: number, agents: RunSummary["agents"]) => ({ runId: `off-${seed}-${agents}`, seed, agents, meko: "off", status: "ok", metrics: record.metrics }) as RunSummary;
  assert.equal(offBaseline(run, [off(7, "rules"), off(42, "llm")]), undefined);
  assert.equal(offBaseline(run, [off(42, "rules")])?.size, record.metrics!.chains.length);
  assert.equal(offBaseline({ ...run, record: { ...record, meko: "off" } }, [off(42, "rules")]), undefined);
});

test("U5: a run pairs with the other side of Meko on the same seed and agents, the newest first, from either side", () => {
  const summary = (runId: string, meko: RunSummary["meko"], extra: Partial<RunSummary> = {}) =>
    ({ runId, seed: 42, agents: "rules", meko, learning: false, status: "ok", metrics: record.metrics, ...extra }) as RunSummary;
  const runs = [summary("off-llm", "off", { agents: "llm" }), summary("off-seed-7", "off", { seed: 7 }), summary("off-failed", "off", { status: "failed", metrics: undefined }),
    summary("dry", "dry"), summary("off", "off"), summary("dry-learning", "dry", { learning: true }), summary("off-older", "off")];
  assert.equal(pairOf(record, runs)?.runId, "off");
  assert.equal(pairOf(offRecord, runs)?.runId, "dry-learning", "an OFF run pairs with a learning run first");
  assert.equal(pairOf(offRecord, runs.filter((s) => !s.learning))?.runId, "dry");
  assert.equal(pairOf({ ...record, agents: "llm" }, runs.slice(1)), undefined, "no OFF run with the AI agents");
});

test("U5: every chain on both sides, s5 stopped earlier with Meko, and each side's numbers its own record's", () => {
  const sides = sidesOf(run, offRun);
  assert.deepEqual([sides.on, sides.off], [run, offRun]);
  assert.deepEqual(sidesOf(offRun, run), sides);
  const pairs = chainPairs(sides);
  assert.deepEqual(pairs.map((p) => [p.chainId, p.on?.chainId, p.off?.chainId]), record.metrics!.chains.map((c) => [c.chainId, c.chainId, c.chainId]));
  const s5 = pairs.find((p) => p.chainId === "s5")!;
  const [on5, off5] = [s5.on!.result.stoppedAt!, s5.off!.result.stoppedAt!];
  assert.ok(on5 < off5);
  assert.equal(chainDiff(s5.off!.result, s5.on!.result), `${off5 - on5} phases earlier`);
  assert.deepEqual(chainPairs({ on: run }).map((p) => p.off), record.metrics!.chains.map(() => undefined));

  const result = (prevented: boolean, stoppedAt: number | null) => ({ chainId: "x", takeoverPhase: 4, prevented, stoppedAt, stepsEarly: null, takeoverMinor: 0 });
  assert.deepEqual([chainDiff(result(true, 4), result(true, 2)), chainDiff(result(true, 2), result(true, 3)), chainDiff(result(true, 3), result(true, 3)),
    chainDiff(result(false, null), result(true, 1)), chainDiff(result(true, 1), result(false, null)), chainDiff(result(false, null), result(false, null))],
  ["2 phases earlier", "1 phase later", "the same phase", "stopped, not taken", "taken, not stopped", "taken both times"]);

  const [on, off] = [record.metrics!, offRecord.metrics!];
  assert.deepEqual(MEASURES.map((x) => x.value(on)), [on.prevented, on.caughtEarly, on.avgStepsEarly, on.lossPreventedMinor]);
  assert.deepEqual(COSTS.map((x) => x.value(off)), [off.legitSensitiveBlocks, off.legitSensitiveStepUps]);
  assert.equal(difference(MEASURES[0]!, on, off), `${on.prevented - off.prevented} more`);
  assert.equal(difference(MEASURES[3]!, off, on), `${fmtInr(on.lossPreventedMinor - off.lossPreventedMinor)} less`);
  assert.equal(difference(MEASURES[0]!, off, off), "the same");
});

test("U5: latency percentiles, and what went through Meko: by tool, per decision, and nothing in an OFF run", () => {
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual([percentile([5, 1, 3], 0.5), percentile([5, 1, 3], 0.95), percentile(hundred, 0.5), percentile(hundred, 0.95), percentile([], 0.5)],
    [3, 5, 50, 95, undefined]);
  const { p50, p95 } = latency(run);
  assert.ok(p50! <= p95!);

  const u = mekoUse(run);
  assert.equal(u.searches - u.knowledge, record.retrievals!.filter((x) => x.tool === "memory_search").length);
  assert.equal(u.calls.reduce((n, [, c]) => n + c, 0), Object.values(record.mekoCalls!).reduce((n, c) => n + c, 0));
  assert.ok(u.calls.every(([, c], i) => i === 0 || u.calls[i - 1]![1] >= c), "the most first");
  assert.ok(u.perDecision.searches >= 1 && u.perDecision.used <= u.perDecision.returned);
  assert.ok(u.matched >= 1, "s1's pattern matched s5's login");
  const none = mekoUse(offRun);
  assert.deepEqual([none.memories, none.searches, none.calls, none.audit, none.perDecision.searches], [0, 0, [], undefined, 0]);
});

test("the run picker names a run in plain words, and a run with Meko off doesn't say it learns; only a held-out stream's says which", () => {
  assert.deepEqual(HELD_OUT, ENGINE_HELD_OUT);
  const run = { seed: 42, learning: true, agents: "rules", startedAt: "2026-12-05T21:07:51Z", status: "ok" } as const;
  assert.equal(runLabel({ ...run, meko: "dry" }), "Meko on, simulated · learns · rule agents · Dec 5 21:07");
  assert.equal(runLabel({ ...run, meko: "on", seed: 101 }), "Stream 101 · Meko on, live · learns · rule agents · Dec 5 21:07");
  assert.equal(runLabel({ ...run, meko: "on", learning: false, agents: "llm" }), "Meko on, live · no learning · AI agents · Dec 5 21:07");
  assert.equal(runLabel({ ...run, meko: "off", status: "failed" }), "Meko off · rule agents · Dec 5 21:07 · failed");
});
