# The live API

How a payments app asks Tripwire about its own events (PRD P3). It runs on the rules alone, learns from what it's told, and makes no Meko call.

**It isn't ready to guard real customers yet.** Shadow mode, a deadline for each answer, sign-in for analysts and deployment are [parts 4–6 of the production plan](production-plan.md).

## Start it

1. Make a key: `node -p "require('crypto').randomBytes(32).toString('hex')"`
2. Put it in `.env` as `TRIPWIRE_API_KEYS=<the key>`. Several keys, separated by commas, all work, so one can be replaced without a gap.
3. Run `npm run live`. It answers on http://127.0.0.1:8788.

Everything it knows is kept in the folder `live-db/`. For real data, set `DATABASE_URL` to a Postgres server (`postgres://…`), connected directly and not through a pooler.

Call it from your server, never from a browser or a phone: the key opens everything. Every request sends `Authorization: Bearer <the key>` and a JSON body.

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

The answer comes with its reasons:

```json
{
  "eventId": "evt_1",
  "answer": "STEP_UP",
  "risk": 0.76,
  "rules": ["txn.payout-new-bank", "device.new-device", "policy.step-up"],
  "reasoning": "STEP-UP: risk 0.76 from payout_new_bank 0.6 (txn.payout-new-bank: ₹60,000 payout to a new bank account); new_device 0.4 (device.new-device: first time dev_9 is used on the account). Policy: risk from 0.5 up to 0.8 gets a one-time code to the registered phone."
}
```

| Answer | What your app does |
| --- | --- |
| `ALLOW` | Goes ahead. |
| `STEP_UP` | Holds the event, sends a one-time code to the registered phone, and reports how it went (call 3). |
| `BLOCK` | Stops the event. |
| `REFUSED` | Stops the event: an earlier stop still counts against this device or account, or its code failed. |

### 3. `POST /v1/outcomes`: what happened next

```json
{ "eventId": "evt_1", "outcome": "code_failed" }
```

| Outcome | When |
| --- | --- |
| `code_passed`, `code_failed` | The customer answered the code. The reply says what to do with the event now: `ALLOW` after a pass, `REFUSED` after a failure. |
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

## When a call fails

| Status | What it means | What to do |
| --- | --- | --- |
| 400, 413 | The request isn't as it must be. The message names the field. | Fix it. |
| 401 | No key, or a wrong one. | Fix it. |
| 409 | It can't be right: an account it doesn't know, an ID already used for another event, a code nobody is waiting for, or a loss on a payment that didn't go through. | Don't send it again as it is. |
| 503, or no answer at all | It may or may not have been saved. | Send the same request again. It counts once. |

A 4xx changed nothing.

## Good to know

- **An event's ID stands for that event alone.** Sent again, it gets the answer on record. Only its `ts` may differ.
- **Requests are handled one at a time, in the order they arrive.** An event that arrives late still counts from its own `ts`. One dated more than 5 minutes ahead is refused.
- **A code waits 30 minutes.** After that its event stays refused, and an answer to it is a 409. A code nobody answers locks nothing.
