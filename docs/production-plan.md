# Taking Tripwire to production

**Status:** approved on 2026-12-25, and all six parts are built. Their branches stayed unmerged until the live batch had run, the same day.

It changed the PRD, which listed "production deployment or scale" as a non-goal. The parts are requirements P1–P6 there.

## Where this gets you
After these six parts, a payments company could run Tripwire as a service beside its own system, first in shadow mode, where it decides but nothing acts on it.

It still won't be **proven on real fraud**. The rules were tuned on one synthetic seed, and only real traffic can show how well they do.

## What was missing on 2026-12-25

| Gap | Where it was | Part |
| --- | --- | --- |
| Nothing takes one event and returns a decision | `replayEvent` returned nothing; it added to a run's record | 1 and 3 |
| The engine needs the answer key | Codes and losses were answered from the labels, and an event without a label stopped the run | 1 |
| Everything is lost on a restart | Locks, cases, signals and events live in memory, and they grow for as long as the process runs | 2 |
| Starting up wipes the shared memory | Each run begins by emptying the signals datapack ([trace.ts](../packages/engine/src/runner/trace.ts)) | 4 |
| Too slow | Live decisions took 1.1 s at the median, 2.7 s at p95 and 11.5 s at worst, almost all of it waiting for Meko (Dec 5, rules) | 4 |
| If Meko fails, everything stops | Any Meko error ends the run | 4 |
| No sign-in | The API answers only on localhost, and anyone there can approve a pattern | 3 and 5 |

## The parts
One PR each, in this order.

**1. One engine, two callers.** *Built.* The engine ([engine.ts](../packages/engine/src/runner/engine.ts)) answers one event at a time: `handle(event)` says ALLOW, STEP-UP, BLOCK or refused. It hears what happened next through `resolve(event, passed)`, a code's result, and `lost(event, when)`, a loss the customer reported. The replay is now a caller that plays the world from the labels, and a lint rule keeps labels out of the engine.
- *Done when:* seeds 42 and 101–105 give exactly the same decisions as before, OFF and dry. They do: their whole run records are the same, with and without learning, and with scripted models in place of the AI ones.
- *Fixed on the way:* a payment waiting for its code was stored as if it had gone through. A replay answers every code at once, so it never mattered there. Live, a thief could have ignored the code, waited three days for the signals to expire, and paid from a device that by then looked familiar. A ₹20,000 payout got through that way in a test, and now gets a code again.
- *Settled in part 3:* a code nobody answers. Its event stays held back, and its decision gets an outcome only when the code expires.

**2. State that survives a restart.** *Built.* Events, signals, decisions, codes, locks and cases go into Postgres tables with migrations ([schema.ts](../packages/engine/src/store/schema.ts)). On a laptop that's PGlite in a folder. In production it's a Postgres server, by its URL. This adds one dependency, `pg`. Each call is one transaction, saved before it's answered, so an event is handled in full or not at all ([service.ts](../packages/engine/src/live/service.ts)).
- *Done when:* killing the process mid-stream and restarting it ends in the same decisions as an unbroken run. It does. Seeds 42 and 101–105 were each killed 14 times on PGlite in a folder and 8 times on a Postgres 18 server. Every decision, signal, code, refusal and case came out the same as in an unbroken run, and the same as in a dry learning replay.
- *Limits:* one process per database, connected directly rather than through a pooler. PGlite in a folder survives a killed process, but maybe not a power cut, so real data belongs on a server.

**3. The live API.** *Built.* `npm run live` serves ([guide](live-api.md)):
- `POST /v1/events`: one event in, the answer and its reasons out;
- `POST /v1/outcomes`: a code's result, a chargeback, or a customer's fraud report;
- `PUT /v1/accounts/:id`: a customer's known devices, payees and home.

Every request needs an API key and passes a strict check: IDs must look like IDs, so no free text hides in them. An event sent twice gets the same answer. Events on one account or device are handled in order.
- *Done when:* seed 42 sent over HTTP gives the same decisions as `npm run replay`, duplicates included. It does: seeds 42 and 101–105, with every request sent twice at once, gave the findings, codes, refusals, decisions and cases of a dry learning replay. So did `npm run live` itself, killed 12 times on seed 42 (a folder) and 8 times on seed 103 (Postgres 18), with a client that only sends again.
- *Speed on a laptop, one request at a time:* an answer took 4 ms at the median and 12 ms at p95 on a folder, and 2 ms and 4 ms on Postgres.
- *Settled on the way:* an event's ID can't be used again for another event, a loss counts only on a payment that went through, a code nobody answers expires after 30 minutes, and travel is measured from an event's own coordinates.
- *Limits:* every customer's profile is held in memory, which is fine up to about 200,000. A customer's "this login wasn't me" isn't taken yet, only a lost payment.

**4. Fast, and safe when something fails.** *Built.*
- **Decisions use the database's own signals, and never wait for Meko.** The plan let one wait up to 800 ms, but the database has every signal, so there was nothing to wait for. Meko gets them in the background ([share.ts](../packages/engine/src/live/share.ts)), if you turn that on.
- **If Meko is down,** decisions carry on, and the signals are sent when it's back.
- **If Tripwire itself fails or is late,** every caller still hears within 800 ms, and is told what to do meanwhile: logins go on, and a code comes before money or control of an account moves.
- **Three modes:** `shadow` (decides, never acts), `step-up` (codes, no blocks) and `enforce`. Shadow is the default.
- **Privacy:** Meko gets keyed hashes instead of real account, device, IP and payee IDs, and none of the sentences. Live mode runs the rules only, because Google may use free-tier prompts to improve its products.
- *Done when:* p95 is under 300 ms at 20 events a second on your laptop without Meko, no decision passes the deadline with Meko, and a test that cuts Meko off mid-stream loses nothing. All three hold. At 22 events a second for a minute, with 100,000 events and 370,000 signals on record and a stand-in for Meko that stopped answering, p95 was 12 ms on Postgres 18 and 10 ms on a folder. The slowest answer took 447 ms. In the test, a stand-in cut off again and again still got every signal, and no decision changed.
- *Fixed on the way:*
  - Strangers behind the same IP address could get a customer blocked. They can still get them asked for a code.
  - Asking for a code on a failed login would let anyone who guesses passwords text the owner over and over. No mode does.
  - An attacker's flood of failed logins slowed down every event after it. Now it doesn't, and it can't bury what came before it either.
  - PGlite crashed Node 24 now and then.
- *Limits:* when a case closes, its pattern is checked against the last 30 days of events. On a busy database that takes about 0.4 s, and the calls behind it wait. Sharing sends one signal at a time, and has only met a stand-in so far, never the real Meko.

**5. Analysts sign in.** *Built.* The dashboard gets a live view of the service ([guide](desk.md)), with accounts, two roles (viewer and reviewer) and a log of who approved what. It has a port of its own, so the app's keys don't open it and an analyst's session doesn't open the app's API.
- *Done when:* nobody can read a case without signing in, or approve one without the reviewer role. A test asks for every route without a session, and for every change as a viewer.
- *Added on the way:* a reviewer can also take a pattern out of use, and give a stopped device one more code. The first version let a reviewer unlock the device outright. That would have been a way in for anyone who can talk a reviewer into it, so now the code decides.
- *Speed:* a page takes 1 to 5 ms at the median with 100,000 events on record, and 15 ms at worst, so the events behind it hardly wait.
- *Limits:* no single sign-on, and no log of who looked at what. A restart signs everyone out. The replay's dashboard (`npm run serve`) has no sign-in, so it still answers only on this computer.

**6. Running it.** *Built.* A Docker image, a health check, JSON logs without secrets or customer data, metrics, a clean shutdown, backup and restore steps, a load test and a runbook ([running Tripwire](running.md)). In CI: dependency updates, code scanning and an audit.
- *Done when:* CI builds the image, starts it and gets a decision out of it. A CI job starts the image with a Postgres of its own and sends it seed 42. It fails if any request fails, if more than 5 in 100 answers take 300 ms, if nothing is stopped, or if the container doesn't stop cleanly.
- *Speed on a laptop:* with 100,000 events and 370,000 signals on record, it kept up with 200 events a second, and 95 in 100 were answered within 7 ms.
- *Fixed on the way:* told to stop while an app kept sending, Tripwire went on answering until it was killed. Nothing was lost, since every call is saved before it's answered, but no restart under load was clean. Now it answers what it's being asked, hangs up, and is gone in a tenth of a second.
- *Tried by hand:* every command in the runbook, on the image, going back to an older version and moving to Postgres 19 included. For seeds 42 and 7, a backup taken in the middle of the stream was restored and carried on from, and ended exactly like the run it was taken from.
- *Limits:* one copy at a time, so a lost machine means a gap until it's started elsewhere. Nothing is ever deleted: there's no tool yet to remove one customer, or what's older than you may keep.

## What code can't give you
- **Real traffic with known fraud cases,** to tune the rules and measure false blocks.
- **A bigger Meko plan,** if the signals of more than about 14,000 events a day should go there. The Standard plan takes 30,000 new memories a month, and it's free only until Jan 31, 2027.
- **A host, and an SMS provider.** Tripwire asks for a code and is told the result; it doesn't send one.
- **A security review and legal advice** before real customer data goes in.

## Order and timing
- **First, the self-learning work** you already approved (Parts 1–3), since the live batch should test it.
- **Then these six,** on their own branches, not merged until the live batch has run. That keeps the held-out results on frozen code.
- **Effort:** roughly 30–60 minutes of my working time per part, so 3–6 hours in all, spread over several usage windows. You'd have six PRs to review.
- **If time runs short,** cut from the end: 6, then 5. Parts 1–4 make the service.
- **For the hackathon,** none of this is needed. The live batch, the walkthroughs and the video matter more to the judges, so those win any clash.

## Two choices the plan makes for you
1. **Decisions use a local copy of the signals** (part 4), with Meko as the shared memory behind it. The other way is to wait for Meko on every decision: simpler, but at today's speed it's too slow for a login page.
2. **Postgres, with PGlite for laptops** (part 2). The SQL stays the same, and it costs nothing to run locally.

## Left out
Several companies on one install, Kafka, a mobile app, training models, and sending the codes.
