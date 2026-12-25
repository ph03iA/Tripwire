# The live API

How a payments app asks Tripwire about its own events (PRD P3, P4). It runs on the rules alone and learns from what it's told. No answer ever waits for Meko: [sharing signals with it](#sharing-signals-with-meko) happens in the background, and only if you turn it on.

**Start in shadow mode,** where it stops nobody (see [Three modes](#three-modes)). Your fraud team watches it and reviews its cases at [the desk](desk.md). To run it on a server, with a database, metrics and backups, see [running Tripwire](running.md).

## Start it

1. Make a key: `node -p "require('crypto').randomBytes(32).toString('hex')"`
2. Put it in `.env` as `TRIPWIRE_API_KEYS=<the key>`. Several keys, separated by commas, all work, so one can be replaced without a gap.
3. Run `npm run live`. It answers on http://127.0.0.1:8788, in shadow mode unless `TRIPWIRE_MODE` in `.env` says otherwise.

Everything it knows is kept in the folder `live-db/`. For real data, set `DATABASE_URL` to a Postgres server (`postgres://…`, version 14 or later), connected directly and not through a pooler.

Call it from your server, never from a browser or a phone: the key opens everything. Every request sends `Authorization: Bearer <the key>` and a JSON body.

## Three modes

| `TRIPWIRE_MODE` | What your app is told |
| --- | --- |
| `shadow`, the default | Always `ALLOW`. Tripwire writes down what it would have done, and asks for no codes. |
| `step-up` | `STEP_UP` wherever Tripwire would ask for a code, block or refuse. Only a failed code stops anything. |
| `enforce` | Everything: codes, blocks and refusals. |

Each reply has both sides: `answer` is what your app does, and `action` is what Tripwire decided, whatever the mode.

1. **In shadow mode,** look at the events whose `action` isn't `ALLOW`. How many would you have stopped or slowed down, and whose were they? Keep reporting losses: Tripwire learns from them here too. It doesn't play out what a stop leads to (a locked device, more codes on that account), so the real numbers will differ somewhat.
2. **In step-up mode,** every `BLOCK` gets a code first. One whose code was passed would have been a mistake, so their share is your false-block rate.
3. **Move to enforce** once you can live with that rate.

Changing the mode takes a restart, and nothing is lost. What a stricter mode had locked is kept, and counts again when that mode is back.

## The three calls

### 1. `PUT /v1/accounts/acc_1`: who the customer is
Send it before the account's first event, and again whenever something in it changes. It replaces what was there.

```json
{
  "registeredPhone": "+919812345678",
  "home": { "country": "IN", "city": "Mumbai" },
  "knownDevices": [{ "id": "dev_1", "userAgent": "Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/140.0.0.0 Mobile" }],
  "knownPayees": ["pay_1"],
  "bankPayee": "bnk_1"
}
```

### 2. `POST /v1/events`: before you act on anything
Send every login, password reset, account change, support contact and payment, failed ones too: a run of failed logins is a signal.

```json
{
  "id": "evt_1",
  "ts": "2026-12-20T10:15:00+05:30",
  "accountId": "acc_1",
  "kind": "transaction",
  "type": "payout",
  "amountMinor": 6000000,
  "currency": "INR",
  "payeeId": "bnk_9",
  "payeeIsNew": true,
  "status": "approved",
  "ip": "203.0.113.7",
  "geo": { "country": "IN", "city": "Nagpur", "lat": 21.15, "lon": 79.09 },
  "deviceId": "dev_9",
  "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/143.0"
}
```

The answer comes with its reasons. In shadow mode, this one's `answer` would be `ALLOW`:

```json
{
  "eventId": "evt_1",
  "answer": "STEP_UP",
  "action": "STEP_UP",
  "risk": 0.76,
  "rules": ["txn.payout-new-bank", "device.new-device", "policy.step-up"],
  "reasoning": "STEP-UP: risk 0.76 from payout_new_bank 0.6 (txn.payout-new-bank: ₹60,000 payout to a new bank account); new_device 0.4 (device.new-device: first time dev_9 is used on the account). Policy: risk from 0.5 up to 0.8 gets a one-time code to the registered phone."
}
```

| Answer | What your app does |
| --- | --- |
| `ALLOW` | Goes ahead. |
| `STEP_UP` | Holds the event, sends a one-time code to the registered phone, and reports how it went (call 3). On a payment your bank has already declined there's nothing to hold: skip the code. |
| `BLOCK` | Stops the event. |
| `REFUSED` | Stops the event: an earlier stop still counts against this device or account, or its code failed. |

A failed login never gets `STEP_UP`. Your password check has already refused it, and a code would only let whoever is guessing send your customer one text after another.

### 3. `POST /v1/outcomes`: what happened next

```json
{ "eventId": "evt_1", "outcome": "code_failed" }
```

| Outcome | When |
| --- | --- |
| `code_passed`, `code_failed` | The customer entered the code, or ran out of tries. One typo isn't a failure: a failed code locks the device out. The reply says what to do with the event now: `ALLOW` after a pass, `REFUSED` after a failure. |
| `lost` | A chargeback, or a customer's report that a payment wasn't theirs. Only a payment that went through counts. |

```json
{ "eventId": "evt_1", "answer": "REFUSED" }
```

Tripwire learns from both: a failed code or a loss confirms an attack, and a passed code clears the device.

## What each event needs

All of them: `id`, `ts` (ISO 8601 with a time zone), `accountId`, `kind`. All but `support_contact` also need `ip`, `geo`, `deviceId` and `userAgent`.

| `kind` | Also needs | May have |
| --- | --- | --- |
| `login` | `success`, `method` (`password`, `otp`) | `failureReason` (`bad_password`, `locked`) |
| `password_reset` | `channel` (`email`, `sms`, `support`) | |
| `account_change` | `field` (`email`, `phone`, `password`, `payout_method`, `2fa_off`), `channel` (`web`, `app`, `support`) | |
| `support_contact` | `channel` (`phone`, `chat`), `intent` (`reset_password`, `change_email`, `other`), `callerPhone`, `callerGeo`, `verification` (`method`: `kba`, `otp`, `none`; and `passed`) | |
| `transaction` | `type` (`card_charge`, `transfer`, `payout`), `amountMinor` in paise, `currency` (`INR`), `status` (`approved`, `declined`) | `payeeId`, `payeeIsNew`, `merchantId`, `merchantCategory` |

- **IDs** are 1 to 64 letters, digits, `_`, `.`, `:` or `-`. Never put a name, an email address or a phone number in one. An event's ID can't end in `-otp`.
- **`geo`** needs `lat` and `lon` for impossible travel to work: without them, Tripwire only knows the distances between nine cities.
- **A field it doesn't know is an error,** so a misspelt one can't go unnoticed.

## When Tripwire doesn't answer

A call hears something within 800 ms, whatever is wrong behind it. Give it one second, and then carry on without it.

On a **503** about an event, the reply says what to do for now:

```json
{ "error": "no answer yet: send it again", "eventId": "evt_1", "answer": "STEP_UP" }
```

With **no reply at all**, do the same yourself:

- a code before a password reset, an account change, a transfer, a payout, or a card charge of ₹10,000 or more;
- everything else goes on, and in shadow mode everything does.

Then **keep sending the same request until it's answered,** after a second at first and less often later. Tripwire judges each event by the ones before it, so it needs them all. When the answer comes late:

| Late answer | What your app does |
| --- | --- |
| `ALLOW` | Nothing more. What you did stands, a refusal after your own code included. |
| `STEP_UP` | Reports how your code went. If you let the event through without one, there's nothing to report. |
| `BLOCK`, `REFUSED` | Stops what it still can: ends the session, or holds the payment. |

Tripwire connects to its database again by itself. A connection that was cut without a sign takes it about 10 seconds to give up on.

## When a call fails

| Status | What it means | What to do |
| --- | --- | --- |
| 400, 413 | The request isn't as it must be. The message names the field. | Fix it. |
| 401 | No key, or a wrong one. | Fix it. |
| 409 | It can't be right: an account it doesn't know, an ID already used for another event, a code nobody is waiting for, or a loss on a payment that didn't go through. | Don't send it again as it is. |
| 503, or no answer at all | It may or may not have been saved. | Carry on [as above](#when-tripwire-doesnt-answer), and send the same request again. It counts once. |

A 4xx changed nothing.

## Sharing signals with Meko

Tripwire decides from its own database, which has every signal. It can also copy them to a Meko datapack, for your other agents to read. That's off until you turn it on:

1. Create a datapack named `tripwire-live` in the Meko portal.
2. Make a key for the IDs, the same way as an API key, and put it in `.env` as `TRIPWIRE_ID_KEY=<the key>`, next to `MEKO_API_KEY`.
3. Set `TRIPWIRE_MEKO=on`, and restart.

**What Meko gets** is each signal's agent, rule, type, score and time. The account, event, device, IP address, payee and merchant are keyed hashes: the same device always has the same hash, so signals still link, but Meko can't tell whose it is. The sentence that explains a signal stays with you, since it can name a city or an amount.

**Keep the ID key as secret as the others,** and don't change it. Whoever has it can work out which hash is whose, and with a new one, new signals no longer link to old ones.

**When Meko is down, or its quota is used up,** answers go on as before. Tripwire tries again, a minute apart at most, and carries on where it stopped. It passes over signals older than 72 hours, since they no longer count in any decision. Meko may hold a signal twice, under the same `key`.

**The quota runs out sooner than you'd think.** In our synthetic streams, 7 events in 100 raise a signal. At that rate, the Standard plan's 30,000 new memories a month cover about 14,000 events a day. A flood of failed logins on one account uses it up faster: from the fifth in 15 minutes, each raises a signal.

## Good to know

- **An event's ID stands for that event alone.** Sent again, it gets the answer on record. Only its `ts` may differ.
- **Requests are handled one at a time, in the order they arrive.** An event that arrives late still counts from its own `ts`. One dated more than 5 minutes ahead is refused.
- **A code waits 30 minutes.** After that its event stays refused, and an answer to it is a 409. A code nobody answers locks nothing.
