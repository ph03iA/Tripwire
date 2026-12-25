# Trace walkthroughs

Four decisions from seed 42's live run, followed from the event to the answer, and one the run got wrong. The run used the rules agents, the real Meko and learning: `42-on-2026-12-25T06-45-30-173Z`, 10.7 minutes, 1,999 events. Every number comes from its run record or from seed 42's stream of events.

Risk combines the strongest signal of each type: 0.6 and 0.4 together make 1 − 0.4 × 0.6 = 0.76. At 0.5 the action needs a one-time code, and at 0.8 it's blocked ([policy](../knowledge/step-up-policy.md)).

## 1. A password reset through the support desk is blocked (s2)

[The decision](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/decision/evt_000795) · account acc_0081 · Nov 6

| Time | What happened | What the agents saw |
| --- | --- | --- |
| 09:30 | Someone calls support as the customer and passes the security questions | **Support agent:** weak verification 0.5, and a caller phone that isn't the registered one 0.4 |
| 09:40 | The caller resets the password, on a phone this account has never used | **Device agent:** a reset from a new device 0.6, a device new to the account 0.4 |
| 09:40 | **BLOCK, risk 0.93** | **Decision agent:** all four signals |
| 09:43 | The same device tries to log in | It gets one recovery code and fails it. Refused |
| 09:47 | It tries to send ₹1,80,000 to a new payee | Refused |

**What the shared memory did.** The decision agent searched Meko for "risk signals about acc_0081, dev_97b8c7, 152.58.52.23". The search brought back the support agent's two signals from ten minutes earlier. Without them the risk is 0.76, which only asks for a code. With Meko off, this reset goes through, and the attacker is stopped one step later.

**The playbook it quoted.** Document `3b1f0978-92b9-437b-9739-457393c231c5`, "Playbook: takeover through the support desk": "A reset or email-change request verified only by security questions, or not verified at all."

**What it learned.** A block gets no answer back, so nothing was learned at 09:40. The failed recovery code at 09:43 confirmed the attack, and Tripwire approved the case's pattern by itself, on probation.

## 2. A repeat attacker is stopped at the login (s1, then s5)

[s1's decision](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/decision/evt_000482) · [s5's decision](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/decision/evt_001436) · [the patterns](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/patterns)

**Nov 3, the first attack.** 38 failed logins hit 16 accounts in 25 minutes, all with one rare browser. One password works, on acc_0014. Three minutes later the attacker changes the email address. The support agent searches Meko and finds the device agent's "new device" signal, so the change scores 0.6 instead of 0.4. With the new device, the risk is 0.76: a code, which the attacker fails.

**The pattern.** The failed code confirms the attack, so Tripwire saves the pattern: that browser, and a spray of failed logins on many accounts. It checks first that the pattern would have matched no other account's login. It's memory `7ba077a3-7c2a-4f6c-a4fa-42b5f00a7835`, on probation.

**Nov 10, the second attack.** The same browser logs in to acc_0076, after 34 failed logins on 13 accounts.
1. The device agent searches for approved patterns with this browser. Meko returns 4 results, and s1's pattern is one of them.
2. Code compares the two: the same browser string, and a spray much like it. That's a match, at 0.9.
3. The device is also new to the account. That rule weighs 0.6 instead of 0.4 since a customer reported a loss that morning.
4. **Risk 0.96: a code, right at the login.** A pattern on probation can't block. The attacker fails the code.
5. The email change and the ₹98,964 payout that follow are refused. The pattern has caught someone, so it's proven, and from then on it can block.

Without the learned pattern, this attacker gets in and is stopped only at the email change, as on Nov 3.

**What it doesn't do well.** The playbook passage this decision quoted, document `b1cdc2af-1e3f-4b45-aac3-a41ca8c67a37`, is about fraud rings. No playbook covers a learned pattern, so the search returned the nearest one.

## 3. A traveller is asked for a code, then left alone (s6)

[The decision](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/decision/evt_001042) · account acc_0019 · Nov 8

- **01:30:** the customer logs in from Delhi, on their usual phone.
- **03:30:** the same phone logs in from Bangkok. That would need 1,458 km/h, so the login agent raises impossible travel at 0.7.
- **STEP-UP at 0.7.** The customer enters the code and carries on.
- **Later that day:** three card payments in Bangkok, ₹2,792, ₹3,393 and ₹3,050. All are allowed without another code.

**The playbook it quoted.** Document `4af17291-294b-4ecd-a31f-5bd2526d8f42`, "Playbook: travel that looks impossible": "Impossible travel on its own is weak evidence."

## 4. A routine payment is allowed

[The decision](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/decision/evt_001731) · account acc_0129 · Nov 12

The customer sends ₹4,438 to a new payee from their own laptop. Every transfer gets a decision, so this one does too.
- The transaction agent looks for an approved pattern with this payee: 5 results, none a match.
- The decision agent looks for risk signals on the account, device, address and payee: 50 results, none about any of them.
- **ALLOW at risk 0**, in 0.8 seconds.

An ALLOW gets no trace turn of its own. It's one line in that day's allow ledger, which is kept in Meko:

```text
17:02 evt_001731 acc_0129 transaction ALLOW reviewed (sensitive), risk 0.00 | knowledgebase_search returned 5, used 0 | memory_search returned 50, used 0
```

## 5. The one it got wrong

[The decision](https://ph03ia.github.io/Tripwire/#/r/42-on-2026-12-25T06-45-30-173Z/decision/evt_001951) · the same customer, acc_0129 · Nov 14

The customer called support from another phone, answered the security questions, reset their password, and logged in on their own phone. The login came right after a support-desk reset (0.7), and they had used a new device the day before (0.4). **Risk 0.82: blocked**, on a phone they had owned all along.

**What the shared memory missed.** The reset a minute earlier was allowed at 0.4. The decision agent searched Meko three times, and none of the searches returned the support call's two signals from ten minutes before. In the first walkthrough, the same kind of search found them.

The trace names both signals behind the block and the rule, so the mistake was easy to see. It's why the policy changed the same day: a device in the customer's profile now gets a code, never a block ([before and after](results.md#a-known-device-gets-a-code-not-a-block-2026-12-25)).

## Where each trace is in Meko

The decisions, their memory searches and their reasoning are in the `tripwire-signals` datapack, under these conversation IDs in the portal's Observe page. The knowledge-base searches have the same IDs, in the run's own datapack, `tripwire-patterns-20261225064442`.

| Walkthrough | Conversation |
| --- | --- |
| 1. s2, acc_0081 | `20a1dd3f76a32acc77a0988cc63a35aa` |
| 2. s1, acc_0014 | `ce4f7d46a308526f92ebcf06380f1c34` |
| 2. s5, acc_0076 | `bf2470797fb29e410791e7ea21132b61` |
| 3. s6, acc_0019 | `dd8de4754f22621d6f648c6f414d0876` |
| 4. The allow ledger | `7ee381d649efa7ce9888f0818e5d957c` |
| 5. The mistake, acc_0129 | `94defd9c3e4f0ffd2963774fd0801d4c` |
