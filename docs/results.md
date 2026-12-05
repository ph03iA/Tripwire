# Results

Definitions are in the [PRD](prd.md#8-evaluation). Seed 42 is the development seed: rules and thresholds are tuned on it. The held-out results (seeds 101–105) come in M6 and go in the README.

## Seed 42, AI agents with the caps and checks (2026-12-05)

A live AI run on #20 (the caps), #22, #23 (the shared-device check) and #24, against the earlier live runs:

| | Rules, ON live (Nov 26) | AI, ON live (Nov 30) | AI, ON live (Dec 5) |
| --- | --- | --- | --- |
| Attack chains prevented (of 9) | 8 | 8 | 8 |
| Caught at least one phase early | 6 | 6 | 6 |
| Average phases early, over prevented chains | 0.88 | 1.13 | 1.13 |
| s1 and s5 stopped at phase | 3 | 2 | 2 |
| BLOCKs on legit customers | 0 | 0 | 0 |
| STEP-UPs on legit sensitive events (of 259) | 17 (6.6%) | 31 (12.0%) | 14 (5.4%) |
| STEP-UPs on all legit events | 20 | 35 | 17 |
| AI signals on legit events | – | 119 | 75 |
| Model `shared_device` signals | – | 28 | 0 |
| Memory searches / KB searches | 311 / 50 | 351 / 82 | 343 / 46 |

Run: `42-on-llm-2026-12-05T09-28-21-425Z`, 34 minutes. It made 168 batch reviews (Gemini 3.5 Flash-Lite, all but one) and 100 decision calls (Gemini 3.1 Flash-Lite), about 900K tokens in all, on free tiers.

What it shows:
- **The caps and the shared-device check bring friction back under the rules'.** Legit sensitive step-ups fell from 31 to 14, near the 12 that the offline replay of #20 predicted. No model `shared_device` was shared, and model signals on legit events fell from 119 to 75. The caps lowered 11 step-ups to ALLOW and one BLOCK to a STEP-UP. The attack results didn't change: 8 of 9 prevented, and s1 and s5 stopped at the login.
- **The decision model agreed with the rules on all 100 of its decisions,** and never asked for more evidence.
- **Fewer legit step-ups than the rules, but partly for the wrong reason.** 14 are in both runs. The AI run added 3: two transfers on accounts whose failed logins in the spray its login model flagged at 0.8, and one transfer its device model scored 0.9 as a new device. It also dropped 6 of the rules run's, and none of those drops is the model's judgment. Each of those decisions lost the rule signal naming its account, because the memory search came back full (20 results, our own `SEARCH_LIMIT`; Meko's default is 10) with 16–20 model signals about other accounts. The rules run's identical searches returned none. The AI run writes more than twice the signals (328 against 149), and 307 of its 343 searches came back full. The crowding doesn't depend on the label, so it reaches attack decisions too; in this run it changed no attack outcome.

Caveat: one run. Model answers vary between runs, and so does Meko's indexing.

## Seed 42, M2.5 AI agents (2026-11-30)

The same stream, with the rules alone and with the AI agents (`--agents llm`), with Meko off and on:

| | Rules, OFF | AI, OFF | AI, OFF, detection fix | Rules, ON live | AI, ON live |
| --- | --- | --- | --- | --- | --- |
| Attack chains prevented (of 9) | 4 | 4 | 4 | 8 | 8 |
| Caught at least one phase early | 1 | 3 | 3 | 6 | 6 |
| Average phases early, over prevented chains | 0.25 | 1.25 | 1.25 | 0.88 | 1.13 |
| s1 and s5 stopped at phase | 4 | 2 | 2 | 3 | 2 |
| BLOCKs on legit customers | 0 | 0 | 0 | 0 | 0 |
| STEP-UPs on legit sensitive events (of 259) | 12 (4.6%) | 15 (5.8%) | 20 (7.7%) | 17 (6.6%) | 31 (12.0%) |
| Legit events refused after a stop | 0 | 0 | 8 | 0 | 0 |
| AI signals on legit events | – | 103 | 83 | – | 119 |

Runs: `42-off-llm-2026-11-30T10-37-47-849Z`, `42-off-llm-2026-11-30T11-00-19-325Z`, `42-on-2026-11-26T17-17-27-003Z` and `42-on-llm-2026-11-30T12-20-11-897Z`. Each AI run made about 165 batch reviews (Gemini 3.5 Flash-Lite, about 590K input tokens) and 100 decision calls (about 240K), all on free tiers.

What it shows:
- **The spray is caught at the login.** With the pattern readings, the login agent's model flags s1's spray (one browser, 16 accounts, failures 40 s apart) and the attacker's successful login, so s1 and s5 are stopped two phases earlier than the rules with Meko off, and one earlier than the rules with Meko on.
- **No legit customer is blocked** in any run.
- **Friction is the cost.** With Meko on, every decision sees every agent's signals, so the detection models' flags on legit customers reach many more decisions: 26 of the AI run's 34 legit step-ups use one, 22 of them only weak ones (0.4–0.6). #20 caps that: a STEP-UP that uses a model signal needs the rules' own signals to reach 0.5, or a model signal of 0.7 or more. An offline replay of the live run from its record (its own searches, signals and judgments) gives back all 270 decisions and every metric on the code that made it. On #20 it gives 15 legit step-ups instead of 34, and 12 on sensitive events (4.6%) instead of 31, with the same 7 attack stops at the same phases. How the model reacts to the new policy text isn't measured until a live run.
- **The decision model mostly agrees with the rules** on the same signals. With Meko off, Gemini 3.1 Flash-Lite changed 15 of 101 decisions: 8 legit step-ups removed, 6 added, and one attack event allowed (a failed login in the spray; s1 was still stopped at its login). In the live run gpt-oss-120b made every decision and changed 3, all legit step-ups removed. One passing failure had taken Gemini 3.1 Flash-Lite out for the run; #20 fixes that.
- **More signals, more repeat searches.** The live AI run made 351 memory searches against the rules' 311. The extra ones are almost all repeats for signals Meko hadn't indexed yet (74 against 37), since the run wrote 371 signals against 149. Knowledge-base searches went from 50 to 82: two for each STEP-UP or BLOCK.

Caveats:
- **One run per version.** Model answers vary between runs.
- **The detection-fix column** also carries a decision change that was reverted: the model raised its risk numbers to keep stepping customers up, and one fallback to the rules locked an account whose owner was then refused 8 times. Its decision numbers don't describe main, and #19 has since replaced those refusals with a code.
- **The first Meko-off AI run predates #18, and both predate #19.** The live run includes both.

## Seed 42, M2 (2026-11-26)

Three runs of the same stream:
- **OFF:** no Meko. Each decision sees only the signals of the agent that owns the event.
- **ON, dry:** the full ON pipeline against the in-process stand-in for Meko, whose search is ideal (every matching signal comes back).
- **ON, live:** the first run against Meko itself, run `42-on-2026-11-26T15-40-33-011Z`.

The OFF and dry columns come from the code after the review fixes (#9–#12). The live run used the code before them, so its chains and call counts stand as measured. Its rates are recomputed from its record with the corrected definitions. The second live run (`42-on-2026-11-26T17-17-27-003Z`), on the fixed code, gave the same result on every count.
- **Same results:** every chain was stopped at the same phase, legit BLOCKs and STEP-UPs matched, and so did the calls by tool (311 memory searches).
- **Recall:** 53 of 109 (0.49).
- **Trace writes:** every one came back with a valid receipt. No `conversation_get` look-up was needed, so the receipt check matches what Meko answers.
- **Quotes:** none is missing. The `risk-rules.md` playbook quote of the first run is now a `credential-stuffing.md` passage.
- **Audit:** it passed, keeping the 149 signals and deleting 0 other memories.

So on this seed, ON mode's live results are stable across runs.

| | OFF | ON, dry | ON, live |
| --- | --- | --- | --- |
| Attack chains prevented (of 9) | 4 | 8 | 8 |
| Caught at least one phase early | 1 | 6 | 6 |
| Average phases early, over prevented chains | 0.25 | 0.88 | 0.88 |
| Loss prevented (of ₹4,72,956) | ₹4,17,399 | ₹4,63,570 | ₹4,63,570 |
| BLOCKs on legit sensitive events (of 259) | 0 (0.0%) | 2 (0.8%) | 0 (0.0%) |
| STEP-UPs on legit sensitive events (of 259) | 12 (4.6%) | 30 (11.6%) | 17 (6.6%) |
| BLOCKs and STEP-UPs on all legit events | 0 and 15 | 3 and 31 | 0 and 20 |
| Legit events refused after a stop | 0 | 6 | 0 |
| The s6 traveler | STEP-UP, passed | STEP-UP, passed | STEP-UP, passed |

Where each chain was stopped. This is the phase number: lower is earlier, and "–" means the money left.

| Chain | Takeover phase | OFF | ON, dry | ON, live |
| --- | --- | --- | --- | --- |
| s1 credential stuffing | 4 | 4 | 3 | 3 |
| s2 support-desk reset | 4 | 3 | 2 | 2 |
| s3 card testing | 2 | 2 | 2 | 2 |
| s4-1 fraud ring | 2 | – | – | – |
| s4-2 | 2 | – | 2 | 2 |
| s4-3, s4-4, s4-5 | 2 | – | 1 | 1 |
| s5 repeat attacker | 4 | 4 | 3 | 3 |

s5 has no learned pattern yet, so it's stopped where s1 is. Stopping it at the login with the approved s1 pattern is M3.

## What Meko's memory did in the live run

Meko's search found about half of what an ideal search would.
- **Recall:** the 268 decision searches should have found 107 earlier signals between them. Meko returned 52 of them (0.49).
- **Noise:** each search returned up to 20 results, and on average 0.39 of them were relevant. The rest named other accounts and devices.
- **Timeouts:** 18 searches still missed a signal written in the last 30 s after the two repeats (A7).

It still changed the outcome. Here is how each ON-mode stop happened:
- **s1 and s5, at the email change, a phase earlier than OFF.** The login's new-device signal reached the email change through Meko. The support agent recalled it and its after-recall rule fired (`support.change-after-new-device`, 0.6). The decision used both signals, STEP-UP at 0.76, and the step-up failed.
- **s2, at the reset.** The device agent's two signals on the reset itself, `device.new-after-reset` and `device.new-device`, give 0.76. In ON mode the decision sees every agent's signals, while in OFF mode only the login agent's. The support call's signals from ten minutes earlier weren't among the search's 20 results. With them, the dry run gets 0.93, a BLOCK.
- **s4-2, at the transfer:** the device agent's `device.shared` on the transfer itself. **s4-3 to s4-5:** their logins were refused, because the stop at s4-2 locked the ring's device (R2).

So on this seed, two of ON's gains come from recalled memory (s1 and s5). The rest come from the decision agent seeing every agent's signals on an event.

The live run's misses also explain its 0 legit BLOCKs, where the dry run had 3, 2 of them on sensitive events. Ideal search links three planted look-alikes, two support-desk resets after a KBA call and an email change after a new-device login, into risk of 0.8 or more. Thresholds and retrieval are tuned in M3. The PRD's target is at most 0.5% BLOCKs on legit sensitive events on the held-out seeds, and the dry run is at 0.8%.

## Traces

- Every STEP-UP and BLOCK, 25 in the live run, has its own turn in its account's case conversation. Each holds the decision record, its reasoning and its plan. Each quotes a playbook passage and a step-up policy passage, by document.
- Every other event is a line in the day's allow ledger: unreviewed ALLOWs, reviewed ALLOWs with their risk, and the 10 events refused after a stop. That's 14 turns, one per day.

Quotes by document:

| Document | Quotes |
| --- | --- |
| `step-up-policy.md` | 25 |
| `credential-stuffing.md` | 14 |
| `fraud-ring.md` | 6 |
| `support-desk-takeover.md` | 3 |
| `risk-rules.md` | 1 |
| `travel.md` | 1 |

The `risk-rules.md` quote is wrong. It's the STEP-UP on `evt_000369`, whose playbook passage came from the risk rules. The fixed code accepts a playbook passage only from a playbook. When none is returned, it lists the gap in the decision's `missingQuotes`.

For the s2 walkthrough (DOC2):
- **s2's case conversation:** `23d635fd45dd626bd9786235936c6ffa`. Its trace in `tripwire-signals` holds the memory searches and the STEP-UP turn. Its two knowledge-base searches show under the same ID in `tripwire-patterns`' Observe (K11).
- **The run conversation:** `f72c153a0afbbabc399e2623a490b975`.
- **The ledger:** `4f7122a7f3a906f101bd5983f93e3037`.

## Hygiene (R8)

- The audit kept the run's 149 signals and deleted 0 other memories. Meko mined nothing from the 39 turns, whose user input is a fixed line with no facts in it. K6's turn, which named an event, left a memory.
- A read of `tripwire-signals` after the run found exactly the 149 signals, every one written by the run.
- Since the review fixes, the audit also runs after a failed run, and it fails when its listing misses any of the run's own signals. Only one live ON run at a time can use the datapack.

## Cost and speed

The dry run's estimate held, apart from the A7 repeat searches. Fewer flagged decisions meant fewer quotes and turns.

| Calls | ON, dry | ON, live |
| --- | --- | --- |
| `memory_search` | 273 | 311 |
| `knowledgebase_search` | 78 | 50 |
| `conversation_add_message` | 53 | 39 |
| `memory_add` | 148 | 149 |
| `conversation_create` (not counted in the quota) | 119 | 119 |

- **Duration:** the live run took 10.6 minutes.
- **Decision latency:** p50 1.1 s and p95 8.3 s, searches included. The p95 is the A7 repeats.
- **Quota this month:** with the week-1 checks, 328 of 1,000 memory searches, 61 of 1,000 KB searches and 44 of 1,000 conversation messages are used.

## For M3

- **Retrieval recall:** raise it from 0.49. Signals all read alike, and `memory_search` has no metadata filter. The AI agents make it worse: in the Dec 5 live run, model signals about other accounts filled the 20 results and pushed out the rule signal naming the account, on 6 legit decisions.
  - phrase each signal around its account and entities;
  - search per entity;
  - or recall signals by listing the run's memories with `memory_get_all`, which isn't a counted search.
- **Look-alikes:** tune thresholds on seed 42 so that ideal retrieval doesn't block them.
- **Locks on known devices:** a stop on an event from a device in the profile locks the owner's own device.
