# The analysts' desk

Where your fraud team sees what a live Tripwire does, and decides what it can't decide alone (PRD P5). `npm run live` serves it on http://127.0.0.1:8789, beside [the live API](live-api.md). Until you let someone in, there's no desk.

## Let someone in

1. Build the pages: `npm run build`. Do it again after each update.
2. Make their password: `npm run analyst -- asha reviewer`. It's shown once.
3. Add the entry it prints to `TRIPWIRE_ANALYSTS` in `.env`, with a comma between entries, and restart `npm run live`.

To shut someone out, remove their entry and restart. If they lose their password, make a new entry and replace the old one. `.env` holds only a hash of each password, and every restart signs everyone out.

| Role | Can |
| --- | --- |
| `viewer` | See everything |
| `reviewer` | See everything, and do what's below |

## What a reviewer can do

Each needs a reason, which goes in the log.

| Action | When | What happens |
| --- | --- | --- |
| **Approve** a draft | It was an attack | Tripwire looks for the pattern on every account, and blocks a match. If the pattern would have matched other customers too, a match only gets a code, until one fails it. |
| **Reject** a draft | It was the customer, or the pattern would hit too many of them | The case ends without a pattern. That's final. |
| **Take a pattern out of use** | It keeps hitting customers | It matches nothing from then on. That's final. |
| **Give a device one more code** | A customer says they failed their code by mistake | When the device comes back to that account, a code goes to the registered phone. A pass clears the device and retires the pattern learned from its stop. A failure stops it again. |

**Nobody can unlock a device without a code.** Otherwise an attacker would only have to talk a reviewer into it.

A case waits for a person when nothing has confirmed the attack, or when its pattern could hit customers. Tripwire settles the others by itself, and logs that too.

## What's on it

- **Desk:** the cases that wait, the latest 100 codes, blocks and refusals, and the patterns.
- **An account:** its stopped devices, its case, its latest 100 events, and its part of the log.
- **An event:** the decision taken apart, with every signal behind it. Find an account or an event by its ID.
- **Log:** the latest 200 lines of who did what, when and why. The desk can't change or remove one.

In shadow mode the same pages show what Tripwire would have done.

## With real customers

- **Put it behind a proxy with https,** on a host name of its own, open only to your own network ([how](running.md#let-others-reach-it)). Browsers keep its session only over https. On this computer it also works in Chrome without; other browsers weren't checked.
- **A session lasts 12 hours,** and no page of another site can use it.
- **It doesn't have** single sign-on, passwords people pick themselves, or a log of who looked at what.
