import assert from "node:assert/strict";
import { test } from "node:test";
import type { RiskSignal } from "../types.js";
import { type Boost, ruleBoosts } from "./boosts.js";

const sig = (ruleId: string, score: number, type = "new_device") => ({ ruleId, type, score, eventId: "e1" }) as RiskSignal;

test("L7: a loss adds 0.2 to each rule that had a signal on it, once at a time, until a code is passed", () => {
  const held = new Map<string, Boost>();
  const [b, boosts] = [ruleBoosts(held), () => [...held.values()]];
  const [device, bank] = [sig("device.new-device", 0.4), sig("txn.payout-new-bank", 0.6)];
  assert.equal(b.weigh(device), device, "nothing is boosted yet");
  b.add("p1", "t1", [device, device, sig("device.pattern-match", 0.9, "pattern_match"), sig("device.ai-review.new_device", 0.6)]);
  assert.deepEqual(boosts(), [{ ruleId: "device.new-device", lossId: "p1", at: "t1" }], "a learned pattern and a model's signal aren't rules");
  assert.deepEqual([b.weigh(device), b.weigh(bank)], [{ ...device, score: 0.6, base: 0.4 }, bank]);
  assert.equal(b.weigh(sig("device.new-device", 0.9)).score, 1, "a score never passes 1");

  b.add("p2", "t2", [device, bank]);
  assert.deepEqual(boosts().map((x) => [x.ruleId, x.lossId]), [["device.new-device", "p1"], ["txn.payout-new-bank", "p2"]], "boosts don't pile up");
  b.undo(["device.new-device"], "e9");
  assert.deepEqual(boosts().map((x) => x.undoneBy), ["e9", undefined]);
  assert.deepEqual([b.weigh(device).score, b.weigh(bank).score], [0.4, 0.8]);
  b.add("p3", "t3", [device]);
  assert.deepEqual([b.weigh(device).score, held.size], [0.6, 3], "the next loss can boost it again");
});
