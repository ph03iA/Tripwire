# Step-up policy

How Tripwire turns risk into an action. The decision agent quotes this policy in every decision it explains.

## Actions by risk

Risk is the noisy-OR of the strongest signal of each type on the account, and on its device, IP address and payee, in the last 72 hours.

- **BLOCK** at risk 0.8 or more. The action is refused and the attacker is locked out (see "After a stop").
- **STEP-UP** at risk from 0.5 up to 0.8. A one-time code goes to the account's registered phone. The action continues only if the code is entered.
- **ALLOW** below 0.5.

## Caps

- **Known device, travel only.** When the only risk is impossible travel, on a device in the account's profile, the action is capped at STEP-UP. Real customers travel with their own phones, and a code to that phone settles it.
- **The agents' models alone.** When only the signals the agents' models added put the risk at 0.8 or more, the action is capped at STEP-UP. A block needs the rules' own evidence; a step-up still stops an attacker, who can't enter the code.
- **A learned pattern on probation.** A pattern on probation can't block. When the other signals don't reach 0.8 without it, the action is capped at STEP-UP (see "Learned patterns").
- **Signals a code has answered.** Once a device passes a one-time code on the account, the signals raised up to then can still ask for another code, but they can't block. A block needs the rules' own signals since that code to reach 0.8. A code asked at the door (see "After a stop") answers for that event's own signals too.
- **Weak model signals.** A STEP-UP that leans on a signal from the agents' models needs the rules' own signals to reach 0.5, or a model signal of 0.7 or more. Otherwise the action is allowed and listed in the allow ledger.
- **What the rules would block.** A model can't allow an event the rules alone would block. The least it gets is a STEP-UP, on the rules' own signals and risk, so nothing that talks a model round can undo a block.

## Learned patterns

A pattern match escalates. A learned pattern is one approved after a case closed. Tripwire approves it by itself only when an outcome confirms the attack: the one-time code failed at the event that closed the case, or the customer reported the loss. It doesn't when the pattern would have matched a login whose owner passed a code. A case that closed on a block waits until the blocked device comes back: a failed recovery code confirms the attack, and a passed one rejects the draft (see "After a stop"). Every other draft waits for an analyst.

At a successful login whose browser string is on fewer than 2% of known devices, the device agent recalls the approved patterns and checks each one against what's visible at that login:

- the same browser string;
- if the pattern has a spray: failed logins with that browser string in the hour before, on at least half as many accounts, with a median gap within a factor of two of the pattern's;
- if the pattern has a new device: a device the account has never used.

A match is a `pattern_match` signal of 0.9. Code measured it, so it counts as the rules' own evidence. What it can do depends on where the pattern stands:

- **On probation:** a pattern Tripwire approved itself. A match asks for a code, but can't block.
- **Proven:** a pattern whose match failed the code, or one an analyst approved. A match blocks.
- **Retired:** a pattern whose match passed the code, because the owner was behind that login. When the match was blocked, its recovery code decides. A retired pattern matches nothing from then on, and its earlier matches stop counting.

## Who decides

- With the AI agents on, the decision agent's model weighs the signals against this policy and the playbooks, and must cite the signals it relies on. The caps above always apply to its answer.
- When there are no signals to weigh, the event is allowed without asking the model. When the model can't give a valid answer, the rule above decides: noisy-OR, then the thresholds.

## When a decision runs

- On every sensitive event: a change of email, phone, password, payout method or two-factor setting; a password reset; any transfer or payout; a card charge of ₹10,000 or more.
- On any event that produces a signal scoring 0.7 or more.
- Every other event is allowed without review and listed, with its reason, in the day's allow ledger.

## Why a step-up stops an attacker

The code goes to the phone on file, not to the person asking. Someone who passed the support desk's security questions, or who holds only a password, can't enter it. A failed step-up counts as a stop, exactly like a block.

## After a stop

- The device that triggered the stop is refused on every account.
- A block gets no answer back, so nobody knows yet whether it was right. When the blocked device comes back to that account, it gets one recovery code. The owner enters it: the device is unlocked everywhere, and the block counts as a mistake. An attacker can't, and the device is refused from then on without another code. A failed login gets no recovery code, because the password check has already refused it.
- The account asks for a one-time code before payments, password resets and account changes from any device that isn't in its profile and hasn't passed a step-up on it. An owner on a new phone enters the code, and that phone is trusted on the account from then on. An attacker can't, and the failed step-up is another stop.
- The owner's own phone keeps working without a code.
