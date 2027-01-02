# Results

Definitions are in the [PRD](prd.md#8-evaluation). Seed 42 is the development seed: rules and thresholds are tuned on it. The held-out results (seeds 101–105) are in the [README](../README.md#results-meko-on-vs-off).

## The live batch (2026-12-25)

The first live runs since self-learning was built. Seed 42 ran with the rules and with the AI agents, each with Meko off and live with learning. The held-out seeds ran with the rules, on frozen code. Their results are in the [README](../README.md#results-meko-on-vs-off), and [below](#the-held-out-seeds-against-the-targets) they're checked against the PRD's targets.

### Seed 42

| | Rules, OFF | Rules, live | AI agents, OFF | AI agents, live |
| --- | --- | --- | --- | --- |
| Attack chains prevented (of 9) | 4 | 8 | 4 | 8 |
| Caught at least one phase early | 1 | 6 | 3 | 6 |
| Phases early, average over the prevented chains | 0.25 | 1.00 | 1.25 | 1.13 |
| s1 and s5 stopped at phase | 4 and 4 | 3 and 2 | 2 and 2 | 2 and 2 |
| s2 stopped at phase | 3 | 2 | 3 | 2 |
| Fraud-ring accounts protected (of 5) | 0 | 4 | 0 | 4 |
| Loss prevented | ₹4,17,399 | ₹4,63,570 | ₹4,17,399 | ₹4,63,570 |
| BLOCKs on legit events | 0 | 1 | 0 | 0 |
| Codes on legit events | 15 | 26 | 19 | 27 |
| Earlier rule signals the decisions' searches found | – | 80 of 106 (0.75) | – | 78 of 103 (0.76) |
| Patterns approved, proven, left for a person | – | 5, 1, 2 | – | 3, 1, 3 |
| Memory / KB searches | – | 292 / 96 | – | 287 / 74 |
| Decision time, p50 / p95 | 0 ms / 0 ms | 1.1 s / 2.9 s | 0 ms / 6.0 s | 0 ms / 6.3 s |
| Run time | 0.1 min | 10.7 min | 22.3 min | 34.8 min |
| Code | `368e453` | `9eb1f29` | `4483e0b` | `4483e0b` |

The runs, in `recorded/`: `42-off-2026-12-24T23-05-24-166Z`, `42-on-2026-12-25T06-45-30-173Z`, `42-off-llm-2026-12-25T08-01-17-749Z` and `42-on-llm-2026-12-25T07-18-34-861Z`. The rules' live run came before [the known-device rule](#a-known-device-gets-a-code-not-a-block-2026-12-25), and it's the reason for it. Both AI runs came after.

What it shows:
- **Shared memory protects four more accounts, with either kind of agent.** All four are in the fraud ring. It also stops s2 one phase sooner, at the password reset.
- **The AI agents recognise s1 and s5 at the login, with or without memory.** Both logins end a spray of failed logins, and the models see it. The rules alone wait for the email change. So the learned pattern moves s5's stop for the rules, and backs up a stop the AI agents make anyway.
- **More memory lowers the AI agents' average.** It's 1.25 phases early with Meko off and 1.13 with it on, because it counts only the chains that were stopped. The ring's four accounts are stopped at the payment or one phase before.
- **The models changed 10 of the 118 decisions they made in the live run.** Five payments were spared a code, each to a payee the customer had paid before. Three got a code the rules wouldn't have asked for, two of them because of [what the prompt got wrong](#what-the-decision-model-was-told-wrong). s2's BLOCK became a code, which the attacker failed, so its pattern was approved on the spot. The last was a failed login, which the model let pass.
- **Meko's search finds about three quarters of the earlier signals,** as on Dec 5. In both live runs, three tries never returned the support call's two signals behind acc_0129's password reset. The attack results match the dry run's, where the search finds everything.
- **A live learning run is slower than the target.** The PRD asks for under 10 minutes. With the rules, seed 42 took 10.7 minutes.

### Two Meko failures

Two live runs stopped on one failed call each, after 881 and 509 events, and used 145 memory searches between them. Both causes are fixed ([#54](https://github.com/ph03iA/Tripwire/pull/54)):
- **A trace turn was answered with `lookup_failed`,** which Meko calls temporary. The client took it as a refusal. Now it tries again after 5 seconds.
- **A signal's write lost its answer and never arrived.** The client stopped rather than risk writing it twice. Now it looks for the signal, and sends it again if it's missing. A late copy does no harm: agents and the audit trust only the ID the run got back.

Neither failure came back in the five held-out live runs that followed. Each wrote every signal, pattern and trace turn once, and the only call sent twice was a memory search on seed 105. So both fixes are tested only against a simulated Meko.

### What the decision model was told wrong

In the two AI runs the models asked for 11 codes that the rules wouldn't have, all from real customers. Most of those answers lean on something the prompt got wrong:
- **It called payees new when the app knew them.** That was every payout to a customer's own bank account, and every payee added since the stream began.
- **It called phones new after days of use.** That was any phone outside the profile, however long the customer had used it.
- **Its known-device rule read as a reason to ask for a code.** "On a device in the account's profile, the action is capped at STEP-UP, whatever the risk." It's only meant to soften a block.

In the live run, 19 of the model's 118 decisions were told a wrong "new". The rules read the app's own facts, so the rules' runs and the held-out results aren't affected.

[#56](https://github.com/ph03iA/Tripwire/pull/56) fixes all three. The prompt takes "new payee" from the app, as the rules do. It says how long ago the device was first used on the account, so an attacker's phone still stands out. And the policy says a known device is never a reason to ask for a code.

To test it, the model answered the same seed-42 decisions with the old prompt and with the new one:

| | Before | After |
| --- | --- | --- |
| Codes for customers, over the 40 decisions the change touches | 12 | 10 |
| Attack steps stopped, over 34 answers (17 decisions, twice each) | 29 | 29 |

Three payouts to customers' own bank accounts, from phones in use for over nine days, went from a code to an allow. One transfer went the other way, from a phone first used two days before. The rules ask for a code there too.

A full run with the AI agents and Meko off, on the corrected prompt, stops the same attacks at the same phases (`42-off-llm-2026-12-25T09-01-53-259Z`, on `6369bd6`). Real customers get 12 codes, against 19 and 15 in the two runs before the fix. It's one run, and the models' answers vary. Its record isn't in `recorded/`, so the demo still compares the live run with an OFF run on the same code.

The AI runs in the tables above are from before the fix.

### The held-out seeds against the targets

The targets are in the [PRD](prd.md#8-evaluation).

| Target (ON / OFF) | 101 | 102 | 103 | 104 | 105 | Met |
| --- | --- | --- | --- | --- | --- | --- |
| At least 8 of 9 chains prevented, and more than OFF | 9 / 4 | 8 / 4 | 8 / 4 | 8 / 4 | 8 / 4 | 5 of 5 |
| s1, s2 and s5 caught early, and more chains early than OFF | 7 / 1 | 6 / 1 | 6 / 1 | 6 / 1 | 6 / 1 | 5 of 5 |
| More phases early on average than OFF | 1.00 / 0.25 | 1.00 / 0.25 | 1.00 / 0.25 | 1.00 / 0.25 | 1.00 / 0.25 | 5 of 5 |
| s5 stopped at an earlier phase than s1, citing the learned pattern (s5 / s1) | 2 / 3 | 2 / 3 | 2 / 3 | 2 / 3 | 2 / 3 | 5 of 5 |
| s2 stopped at an earlier phase than OFF | 2 / 3 | 2 / 3 | 2 / 3 | 2 / 3 | 2 / 3 | 5 of 5 |
| No BLOCK on the traveller (s6) | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 5 of 5 |
| Wrong BLOCKs at most 0.5% of legit sensitive events | 0 of 259 | 0 of 272 | 0 of 277 | 0 of 257 | 0 of 260 | 5 of 5 |
| Every decision explained in a Meko trace | yes | yes | yes | yes | yes | 5 of 5 |
| Only signals and approved patterns left in memory | yes | yes | yes | yes | yes | 5 of 5 |

Every seed meets all nine. What else the runs show:
- **The one attack missed is the fraud ring's first account,** on four of the five seeds. Nothing is known about the ring yet, and its payment looks normal. On seed 101 that payment was 9 times the customer's usual amount, so it got a code. The attacker failed it.
- **The price is codes.** With Meko on, 117 of 1,325 real customers' sensitive actions got a code (8.8%), against 51 without it (3.8%). That's about 13 more in each 14-day stream. [Which rules ask for them](#which-rules-ask-for-the-codes) is below.
- **The known-device rule kept eight customers from being blocked:** two on seed 101, two on 102 and four on 104. Each got a code and passed it.
- **The learned pattern works on every seed.** s1's attacker fails a code, so its pattern is approved. It then stops s5 at the login, a phase earlier than s1, and is proven. Over the five runs 23 patterns were approved, 5 were proven and none was retired. Six cases were left for a person.
- **Meko's search found 381 of 487 earlier signals (78%),** from 70% on seed 102 to 94% on 101. Each seed still stopped as many attacks as its dry run, where the search finds everything.
- **Four of the five live runs took longer than the PRD's 10 minutes:** 9.6 minutes for seed 101, and 10.5 to 11.2 for the others.

Each seed ran live once, so these results don't show how much a live run varies from one time to the next.

### Which rules ask for the codes

One run has only 5 stops, too few to judge a rule by. So `npm run rule-record` files the decisions of these five live runs in Postgres, and asks what each rule did over all of them (R9). The live database (AMP, 2027-01-03) and one in process give the same answer:

Live runs with the rules agents on 5 seeds (101, 102, 103, 104, 105): 1370 decisions, 133 codes that customers passed, 25 stops.

| Rule behind the decision | Codes customers passed | Not asked without it | Stops: a failed code or a block |
| --- | --- | --- | --- |
| `support.sensitive-change` | 62 | 29 | 0 |
| `txn.amount-anomaly` | 58 | 19 | 7 |
| `support.weak-verification` | 38 | 20 | 5 |
| `txn.payout-new-bank` | 36 | 21 | 0 |
| `device.new-device` | 23 | 13 | 24 |
| `login.after-support-reset` | 14 | 2 | 0 |
| `txn.high-value-new-payee` | 13 | 13 | 0 |
| `support.caller-mismatch` | 10 | 0 | 5 |
| `login.impossible-travel` | 6 | 6 | 0 |
| `txn.card-testing` | 5 | 3 | 0 |
| `device.shared` | 4 | 3 | 4 |
| `support.change-after-new-device` | 4 | 3 | 5 |
| `device.pattern-probation` | 3 | 3 | 5 |
| `device.new-after-reset` | 1 | 0 | 5 |
| `txn.cash-out-after-testing` | 1 | 1 | 5 |

- **`support.sensitive-change` asks customers, and is behind no stop here.** It fires when an email, phone number, payout method or 2FA setting changes. It's behind 62 of the 133 codes, and 29 of them wouldn't have been asked without it. In 36 of them, a payout to a new bank account followed the change.
- **Meko is what brings it to those decisions.** With Meko off, it's behind 7 codes. Of the 68 customers' codes that only the Meko ON runs asked for, 33 have it behind them.
- **No stops doesn't mean no use.** With Meko on, attackers are stopped before they pay out, so `txn.payout-new-bank` never gets to stop one. With Meko off, it's behind 10 of the 15 codes that attackers failed.
- **Nothing is tuned on this table.** These are the held-out seeds (D5). A change to a rule would be tuned on seed 42, and reported on seeds it wasn't tuned on.

The table counts decisions. Customers passed five more codes at the door, when their device came back after a stop. None of the blocks was on a customer.

## Self-learning (2026-12-25)

Dry learning runs with the rules, before and after each part. Dry searches find every matching signal, so these runs show the logic and not Meko's retrieval. Seeds 101–105 are only counted here, never tuned on (D5).

### Part 1: approval by evidence

Before, a stand-in for an analyst read the labels and approved each confirmed attack a simulated day later. Now a failed code or a reported loss approves the pattern, on probation (PRD L3, L6).

| Seed | Chains stopped (of 9) | Caught early | BLOCKs on legit events | Codes on legit events | Legit events refused after a stop | Drafts approved | Left for a person |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 42 | 8 | 6 | 3 | 31 | 6 | 6 → 4 | 1 → 5 |
| 101 | 9 | 7 | 6 | 22 | 38 | 5 → 3 | 0 → 7 |
| 102 | 8 | 6 | 4 | 20 | 11 | 6 → 4 | 0 → 5 |
| 103 | 8 | 6 | 4 → 3 | 30 → 33 | 22 → 17 | 6 → 3 | 0 → 6 |
| 104 | 8 | 6 | 9 | 26 | 51 | 6 → 4 | 0 → 5 |
| 105 | 8 | 6 | 3 | 26 | 21 | 6 → 4 | 0 → 5 |

What it shows:
- **The attack results hold without the labels.** Every chain stops at the same phase as before, and the same money is kept. With Meko OFF, nothing changes.
- **The pattern still pays off, and now it's proven by what happens.** On every seed, s1 fails a code and its pattern is approved. At s5's login the pattern matches, on probation: on seed 42, at risk 0.94, the login gets a code instead of a BLOCK. s5 fails it, at the same phase 2 of 4, and the pattern is proven.
- **No customer's case is approved.** Each one closed on a BLOCK, which confirms nothing, so it waits for a person, as do the attacks that closed on one. No pattern was retired, because none matched a customer's login.
- **Probation spared one customer.** On seed 103, s5's victim makes a payment while the pattern's signal is still on their account. A proven pattern blocked it, and refused their phone 4 more times. On probation they get codes, and pass them.

### Part 2: recovery codes

Before, a blocked device was refused on every account for the rest of the run, so one mistaken BLOCK shut a customer out. Now it gets one recovery code when it comes back to the account it was blocked on, and the answer says whether the BLOCK was right (PRD R2, L3). A code the device has passed also answers for the signals before it, so they can't block it (C2).

| Seed | Chains stopped (of 9) | Caught early | BLOCKs on legit events | Codes on legit events | Legit events refused | Drafts approved | Drafts rejected | Left for a person |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 42 | 8 | 6 | 3 → 2 | 31 → 33 | 6 → 2 | 4 → 5 | 0 → 1 | 5 → 2 |
| 101 | 9 | 7 | 6 → 4 | 22 → 27 | 38 → 4 | 3 → 4 | 0 → 3 | 7 → 2 |
| 102 | 8 | 6 | 4 → 2 | 20 → 25 | 11 → 2 | 4 → 5 | 0 → 1 | 5 → 1 |
| 103 | 8 | 6 | 3 → 0 | 33 → 38 | 17 → 0 | 3 → 4 | 0 | 6 → 2 |
| 104 | 8 | 6 | 9 → 7 | 26 → 36 | 51 → 7 | 4 → 5 | 0 → 3 | 5 → 1 |
| 105 | 8 | 6 | 3 → 0 | 26 → 32 | 21 → 0 | 4 → 5 | 0 | 5 → 1 |

What it shows:
- **A mistaken BLOCK no longer shuts a customer out.** The only customer events still refused are the mistaken BLOCKs themselves. Before, seed 104's 9 mistaken BLOCKs refused 42 more events after them.
- **13 of the 28 mistaken BLOCKs don't happen any more.** Their device had already passed a code on the account, and nothing since then was at BLOCK level.
- **Attackers gain nothing.** No decision and no refusal on an attack event differs, on any seed.
- **A BLOCK now gets an answer.** On every seed, s2's attacker comes back after the BLOCK at the reset and fails the recovery code, which confirms the case and approves its pattern. The drafts of 8 mistaken BLOCKs are rejected without a person. The 9 that still wait are BLOCKs whose device never came back to the account, s3's on every seed among them.
- **With Meko OFF,** only seed 104 changes: 9 → 1 customer events refused, and 16 → 17 codes.

What it doesn't show: no attacker here ever passes a code. One who does, with a hijacked phone number or a code talked out of the customer, is let back in, and the signals up to that code can no longer block them. Those signals still ask for a new code at every sensitive action.

### Part 3: learning from misses

Before, only a login could match a learned pattern, and a loss taught the rules nothing. Now a pattern also comes back by a payee or by a sequence of events (PRD A6). When a customer reports a loss, each rule that had a signal on it weighs 0.2 more, until a customer passes a code that only the boost asked for (L7).

| Seed | Chains stopped (of 9) | Caught early | BLOCKs on legit events | Codes on legit events | Rule boosted after a loss | Until a customer passed a code | Pattern searches (browser + payee + sequence) | Knowledge-base searches |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 42 | 8 | 6 | 2 | 33 → 34 | `device.new-device` | 24 h later | 7 + 24 + 0 | 91 → 112 |
| 101 | 9 | 7 | 4 | 27 | no loss | | 9 + 20 + 0 | 80 → 94 |
| 102 | 8 | 6 | 2 | 25 → 26 | `device.new-device` | 34 h later | 8 + 15 + 0 | 76 → 88 |
| 103 | 8 | 6 | 0 | 38 → 39 | `device.new-device` | 5 h later | 10 + 13 + 0 | 100 → 110 |
| 104 | 8 | 6 | 7 | 36 → 37 | `device.new-device` | 1.5 h later | 11 + 13 + 0 | 98 → 109 |
| 105 | 8 | 6 | 0 | 32 → 33 | `device.new-device` | 26 h later | 12 + 11 + 0 | 86 → 96 |

What it shows:
- **On these streams it costs one customer's code per loss, and catches nothing more.** The one chain that gets through, s4-1, had a single signal: a device new to the account (0.4). Boosted to 0.6, that rule asks for a code at the next transfer from an account where a new device logged in within the last 72 hours. On four seeds that's a customer on their own new phone. On seed 42 it's the customer who lost the money, paying from their usual phone: the thief's login still counts against the account. They pass it, and the boost is undone. That's the only decision that changes on any seed.
- **The ring's mule account does come back, but its device is refused first.** After a payee pattern is approved, the ring pays the same account from 2 to 4 more victims on every seed. All those payments come from the device the first stop locked, so none gets as far as the pattern. It would count against a ring that changes devices.
- **No sequence pattern is approved.** Every draft that counts on one comes from a case that closed on a BLOCK. s3's device never comes back, and the rest are customers', which are rejected or wait for a person.
- **The cost is 10 to 21 more knowledge-base searches a run.** Memory searches don't change. With Meko OFF, nothing changes.

So what these two are for shows only on hand-built streams, in `runner/replay.test.ts`: a second victim's payment to the same mule account from another device, and a second attacker that gets a code only because of the boost.

## A known device gets a code, not a block (2026-12-25)

Seed 42's live learning run with the rules (`42-on-2026-12-25T06-45-30-173Z`) met M3's exit criterion: s5's login matched s1's pattern and failed its code, and no other login matched a pattern. It also blocked acc_0129 again, at 0.82, on a device in their profile. The plan had already said what follows: a BLOCK on a device in the account's profile becomes a STEP-UP (PRD C2). This replaces the cap on travel alone, which never fired in a recorded run, since the travel rule's 0.7 is a STEP-UP anyway. The decision rests on seed 42 alone (D5).

| Seed 42, rules | OFF before | OFF after | Dry before | Dry after |
| --- | --- | --- | --- | --- |
| Attack chains prevented (of 9) | 4 | 4 | 8 | 8 |
| Phases early, average | 0.25 | 0.25 | 1.00 | 1.00 |
| BLOCKs on legit events | 0 | 0 | 2 | **0** |
| Codes on legit events | 15 | 15 | 34 | 36 |

What it shows:
- **Both wrong BLOCKs become codes the owners pass.** acc_0113's was at 0.86 and acc_0129's at 0.82. acc_0129's next login gets a code of its own, where it used to get the recovery code.
- **No attack changes.** Every chain stops at the same phase. The two BLOCKs on attacks (s2, s3) are on devices new to the account, so they stand.
- **A model still can't wave such an event through.** Where the rules' own evidence is at BLOCK level, a model's ALLOW gets a code, on a known device too.
- **The limit is a stolen phone.** A thief who holds the owner's phone gets the code as well, where a BLOCK would have stopped them. No attacker in the streams does that, so these runs can't show what it costs.

## Seed 42, M3: the learning loop (2026-12-05)

On the M3 stack (#25–#29). A learning run closes cases, drafts each one's pattern, approves confirmed attacks a simulated day later, promotes their patterns, and recalls them at rare-browser logins. A run without learning (`--learning off`) does none of it. The learning runs are dry: live runs wait until the whole app is built (M6), to keep the Meko quota for them.

| | OFF | Dry, without learning | Dry, with learning | Live, without learning |
| --- | --- | --- | --- | --- |
| s1 stopped at phase | 4 | 3 | 3 | 3 |
| s5 stopped at phase | 4 | 3 | **2** | 3 |
| Attack chains prevented (of 9) | 4 | 8 | 8 | 8 |
| Caught at least one phase early | 1 | 6 | 6 | 6 |
| BLOCKs on legit customers | 0 | 3 | 3 | 1 |
| STEP-UPs on legit sensitive events (of 259) | 12 | 30 | 30 | 23 (8.9%) |
| Rule signals found by decision searches | – | all (ideal search) | all | 81 of 107 (0.76) |
| Memory searches / KB searches | – | 273 / 78 | 273 / 91 | 292 / 62 |

Live run: `42-on-2026-12-05T16-38-05-061Z`, 9.8 minutes, rules alone.

What it shows:
- **The pattern pays off in the dry run.** s1's case closes at its email change. Its draft keeps the rare browser string and the spray (16 accounts, failures about 40 s apart), and the simulated analyst approves it on Nov 4 because it would have matched no legit login. At s5's login on Nov 10, the device agent's search returns it, code finds the same browser string and a spray of 13 accounts in the hour before, and the `pattern_match` signal (0.9) with the new device (0.4) blocks at 0.94. Without learning, s5 gets in and is stopped at the email change, as s1 was.
- **No decoy matches.** The 4 customers who share s1's browser string make the other 10 rare-browser logins. 6 come after the approval and get the pattern back. None has the spray, so none matches, and none gets a decision.
- **Every learning has an approval.** The dry run promotes 6 patterns (s1, s2, s3, s4-1, s4-2, s5), each with its own approval conversation. It rejects 2 drafts from legit cases and leaves 1 for a person (acc_0129).
- **Live, the higher search limit reaches the rules too.** The live run without learning found 0.76 of the rule signals, against 0.49 on Nov 26 at a limit of 20. The attack results are the same. Friction rose: all 20 of Nov 26's legit flags again, plus 5 payments from a device new to the account with an unusual amount (0.64), and 1 transfer.
- **One look-alike was blocked live:** acc_0129's login after a support-desk reset, on a device in its profile, at 0.82. The block locked the owner's device, and one later event of theirs was refused. It's a login, not a sensitive event, so the BLOCK rate on legit sensitive events stays 0%. Every legit BLOCK so far, live and dry, has been on a device in the account's profile, and every attack BLOCK on a new device.

The live learning runs came with [the live batch](#the-live-batch-2026-12-25).

## Seed 42, AI agents with model signals out of recall (2026-12-05, afternoon)

The same stream after model signals moved to their own conversation, so decision searches return rule signals only, with the search limit raised from 20 to 50 ([the spike](spikes.md#other-things-learned)):

| | Rules, ON live (Nov 26) | AI, ON live (Dec 5, morning) | AI, ON live (Dec 5, afternoon) |
| --- | --- | --- | --- |
| Rule signals found by decision searches | 52 of 107 (0.49) | 18 of 103 (0.17) | 79 of 104 (0.76) |
| Found within the first 20 results | 0.49 | 0.17 | 0.48 |
| Attack chains prevented (of 9) | 8 | 8 | 8 |
| Caught at least one phase early | 6 | 6 | 6 |
| Average phases early, over prevented chains | 0.88 | 1.13 | 1.13 |
| s1 and s5 stopped at phase | 3 | 2 | 2 |
| BLOCKs on legit customers | 0 | 0 | 0 |
| STEP-UPs on legit sensitive events (of 259) | 17 (6.6%) | 14 (5.4%) | 26 (10.0%) |
| STEP-UPs on all legit events | 20 | 17 | 30 |
| Memory searches / KB searches | 311 / 50 | 343 / 46 | 288 / 70 |

Run: `42-on-llm-2026-12-05T13-14-54-426Z`, 35 minutes. It made 186 batch reviews (Gemini 3.5 Flash-Lite) and 119 model decisions (Gemini 3.1 Flash-Lite), about 970K tokens in all, on free tiers.

What it shows:
- **Recall is back, above the rules run's.** 0.76 at the limit of 50, and 0.48 within each answer's first 20, the rules run's level. No search returned a model signal. Repeat searches for signals still being indexed fell from 68 to 12, because model signals no longer count as missing.
- **The attack results didn't change:** 8 of 9 prevented, s1 and s5 stopped at the login. The decision model lowered two attack decisions. s2's BLOCK at the reset became a STEP-UP, which the attacker failed, so s2 still stopped there. An s5 probe's failed login went from STEP-UP to ALLOW, and the password check refused it anyway.
- **Friction went up, because decisions now see the signals.** On legit decisions, the rules' own verdict asked for a code 27 times, against 17 in the morning run. The decision model lowered 5 of those to ALLOW and the one legit BLOCK to a STEP-UP. It also raised 6 from ALLOW at 0.4 to a STEP-UP, 5 of them on an earlier rule signal on the account that the search now finds. The morning run's decision model agreed with the rules every time.
- **So the thresholds were tuned on a search that found half the signals.** With the signals found, they give 10% friction on legit sensitive events. M3's tuning on seed 42 takes this up.

Caveat: one run. Model answers vary between runs, and so does Meko's indexing.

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

## Open items

- **Retrieval recall:** done for the AI agents. Model signals now go under their own conversation, and the limit is 50: recall went from 0.17 to 0.76 (above). It costs friction: legit sensitive step-ups went from 14 to 26.
- **Look-alikes, and locks on known devices:** done. A device in the account's profile gets a code, never a BLOCK (above).
