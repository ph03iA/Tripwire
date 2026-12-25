# Step-up policy

How Tripwire turns risk into an action. The decision agent quotes this policy in every decision it explains.

## Actions by risk

Risk is the noisy-OR of the strongest signal of each type on the account, and on its device, IP address and payee, in the last 72 hours.

- **BLOCK** at risk 0.8 or more. The action is refused and the attacker is locked out (see "After a stop").
- **STEP-UP** at risk from 0.5 up to 0.8. A one-time code goes to the account's registered phone. The action continues only if the code is entered.
- **ALLOW** below 0.5.

A failed login never gets a code. The password check has already refused it, and a code would only let whoever is guessing send the owner one text after another. Its risk still counts: at 0.8 its device is locked out, unless it's in the account's profile.

## Caps

- **The agents' models alone.** When only the signals the agents' models added put the risk at 0.8 or more, the action is capped at STEP-UP. A block needs the rules' own evidence; a step-up still stops an attacker, who can't enter the code.
- **A boost after a loss.** A boost can't block. When the signals don't reach 0.8 without it, the action is capped at STEP-UP (see "After a loss").
- **A learned pattern on probation.** A pattern on probation can't block. When the other signals don't reach 0.8 without it, the action is capped at STEP-UP (see "Learned patterns").
- **Strangers on one IP address.** A mobile carrier puts thousands of customers behind one IP address. Signals on other accounts that share only the event's IP address, not its device or payee, can ask for a code, but they can't block. When the other signals don't reach 0.8 without them, the action is capped at STEP-UP.
- **Signals a code has answered.** Once a device passes a one-time code on the account, the signals raised up to then can still ask for another code, but they can't block. A block needs the rules' own signals since that code to reach 0.8. A code asked at the door (see "After a stop") answers for that event's own signals too.
- **Known device.** On a device in the account's profile, a BLOCK becomes a STEP-UP. The owner enters the code and carries on, where a block would lock them out of their own phone. Someone who only has the password can't enter it. This only softens a block: a known device is never a reason to ask for a code, and below 0.5 the action is allowed as usual.
- **Weak model signals.** A STEP-UP that leans on a signal from the agents' models needs the rules' own signals to reach 0.5, or a model signal of 0.7 or more. Otherwise the action is allowed and listed in the allow ledger.
- **What the rules would block.** A model can't allow an event the rules alone would block, or would on a device outside the account's profile. The least it gets is a STEP-UP, on the rules' own signals and risk, so nothing that talks a model round can undo a block.

## Learned patterns

A pattern match escalates. A learned pattern is one approved after a case closed. Tripwire approves it by itself only when an outcome confirms the attack: the one-time code failed at the event that closed the case, or the customer reported the loss. It doesn't when the pattern would have matched an event whose owner passed a code, or when it counts on a sequence of events that other accounts followed too. A case that closed on a block waits until the blocked device comes back: a failed recovery code confirms the attack, and a passed one rejects the draft (see "After a stop"). Every other draft waits for an analyst.

An agent recalls the approved patterns at an event where one could match, and checks each one against what's visible there:

- **By browser:** the device agent, at a successful login whose browser string is on fewer than 2% of known devices. The pattern must have the same browser string. If it has a spray: failed logins with that browser string in the hour before, on at least half as many accounts, with a median gap within a factor of two of the pattern's. If it has a new device: a device the account has never used.
- **By payee:** the transaction agent, at a payment to a payee new to the account. The payee must be in the pattern, and have been new in its case too. That's enough on its own, since an attacker changes browsers more easily than mule accounts.
- **By sequence:** the event's own agent, at a payment or a credential change. The account's last hour must hold the pattern's steps in order, and end with this one. If the pattern has a browser string or a new device, they must match here too.

A match is a `pattern_match` signal of 0.9. Code measured it, so it counts as the rules' own evidence. What it can do depends on where the pattern stands:

- **On probation:** a pattern Tripwire approved itself. A match asks for a code, but can't block.
- **Proven:** a pattern whose match failed the code, or one an analyst approved that would have matched nothing on another account. A match blocks.
- **Retired:** a pattern whose match passed the code, because the owner was behind that event. When the match was blocked, its recovery code decides. A retired pattern matches nothing from then on, and its earlier matches stop counting.

## After a loss

When a customer reports money lost, each rule that had a signal on their account in the hour up to the payment had seen something and let it through. Each of those rules gets a boost: its signals weigh 0.2 more in every later decision, on every account, so an event like it is likelier to get a code. A boost can't block (see "Caps").

A boost ends the first time a customer passes a code that only the boost asked for: the rule was right to let events like that through. Learned patterns and the agents' models get no boost.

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
- A block gets no answer back, so nobody knows yet whether it was right. When the blocked device comes back to that account, it gets one recovery code. The owner enters it: the device is unlocked everywhere, and the block counts as a mistake. An attacker can't, and the device is refused from then on without another code.
- The account asks for a one-time code before payments, password resets and account changes from any device that isn't in its profile and hasn't passed a step-up on it. An owner on a new phone enters the code, and that phone is trusted on the account from then on. An attacker can't, and the failed step-up is another stop.
- The owner's own phone keeps working without a code.
