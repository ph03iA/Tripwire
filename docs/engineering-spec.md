# Tripwire: Engineering Spec

| | |
| --- | --- |
| Status | v1, 2026-11-23 |
| Scope | How Tripwire is built: module boundaries, contracts, algorithms, storage, Meko integration, errors, testing, CI and the PR workflow |
| Related | [PRD](prd.md) (what and why) · [Build plan](plan.md) (when) · [Technical design](design.md) (data model and scenarios) · [Meko API notes](meko-api.md) |

When documents disagree, the PRD wins on behavior and this spec wins on implementation. Update both in the same PR when a decision changes.

## 1. Engineering rules

These apply to every PR. CI enforces the first two.

1. **Complexity ≤ 10 per function**, enforced by ESLint's `complexity` rule (AGENTS.md). 6–10 is "watch": split it if you touch it anyway. To lower it, prefer guard clauses, named predicates and lookup tables over clever one-liners.
2. **Lint, typecheck and tests pass** on Node 22 and 24.
3. **The smallest complete change** (ponytail):
   - Reuse what the repo has, then the standard library, then an installed dependency.
   - No speculative options, wrappers or "for later" code.
   - A known limit gets a `shortcut: <the limit>, <when to upgrade>` comment.
4. **Every non-trivial piece of logic has a test** (a branch, a loop, a parser, a rule, a query). Tests use a real PGlite database, not mocks, wherever the code touches the store.
5. **Never cut:**
   - validation at trust boundaries (env, CLI args, Meko responses, HTTP input)
   - error handling that prevents data loss or wrong metrics
   - security
   - accessibility
6. **The engine never sees ground truth.** The agents, the learning loop, the engine that runs them and the live service around it (`src/agents/`, `src/learning/`, `src/runner/`, `src/live/`) may not import the generator, the replay, the metrics or the `Label` type (ESLint `no-restricted-imports`). In a run, only the replay (for OTP outcomes and reported losses) and `metrics.ts` read labels.
7. **Deterministic by default:** same seed and mode, same decisions with `--agents rules`. With `--agents llm` the models' answers vary, so every model call is recorded (the run record and `runs/llm-usage.jsonl`), and each model decision keeps the rules' own answer beside it. No `Date.now()` or `Math.random()` in decision paths. Time comes from the event being replayed.

## 2. Module map

```
packages/engine/src/
  types.ts                 events, labels, profiles, signals (shared by everything)
  generator/               seeded stream (done): world, scenarios, decoys, background, generate, CLI
  store/db.ts schema.ts    the database (P2): PGlite in memory or in a folder, or a Postgres server; migrations, transactions, saved maps
  store/store.ts           the events, and the named history queries
  store/lock.ts            lock files: one live ON run per signals datapack, one Tripwire per database folder
  agents/
    types.ts               Agent, Rule, Finding, AgentContext
    login.ts device.ts txn.ts support.ts   one detection agent each: a list of rules
    geo.ts                 distances for impossible travel: an event's own coordinates, or a few cities'
    index.ts               AGENTS, ownerOf(), detect(), noisyOr()
  knowledge/render.ts      renders knowledge/risk-rules.md from the agents' rules
  knowledge/upload.ts      uploads knowledge/ into tripwire-patterns; npm run upload-knowledge
  agents/decision.ts       decision agent: triggers, risk, policy, the caps (capAction), reasoning (pure)
  agents/review.ts readings.ts batch.ts   AI detection (M2.5): batch prompt and checks, the floor, pattern readings and alarm, batching
  agents/judgment.ts       AI decision (M2.5): prompt, answer checks, guardrails
  learning/indicators.ts recall.ts analyst.ts   M3: what code measures on a closed case and how a pattern matches an event; where each kind of pattern is searched for (A6); the analyst's template, prompt and checks
  llm/client.ts models.ts budget.ts   Gemini and Groq chat client (fetch, strict JSON), candidates and model lists, daily quota log and guard
  llm/check.ts check-cli.ts            npm run llm-check: the same calls to every candidate model, scored against the labels
  signals/local.ts         OFF mode: each agent's own signals, in process
  signals/meko.ts          ON mode: everyone's signals through Meko, one search per event
  signals/stored.ts        a live service: everyone's signals, from its own database (P2)
  config.ts                env parsing and validation
  meko/mcp.ts rest.ts      Meko client; retry.ts holds the retry policy, spike.ts the week-1 checks
  meko/dry.ts              in-process stand-in for Meko: --meko dry, and the tests' Meko
  runner/engine.ts         one event in, its answer out (P1): the lock at the door, the agents, the decision; then a code's result or a reported loss
  runner/modes.ts          how much is done about a decision: shadow, step-up, enforce (P4)
  runner/replay.ts         the world simulator around the engine: codes and losses from the labels, the run record
  runner/journal.ts        what the engine writes down, in its database: findings, signals, decisions, refusals, artifacts (P2)
  runner/outcomes.ts       stops and locks
  runner/trace.ts          run, case and ledger conversations, quotes, trace turns, artifacts, the R8 audit
  runner/cases.ts          M3: a learning run's cases: when one closes, the analyst's draft, its artifacts, approval from evidence, each pattern's standing, pattern recall
  runner/boosts.ts         the rules a reported loss boosts, until a passed code undoes it (L7)
  runner/promote.ts approve-cli.ts   M3: approving a pattern (K4's flow), and npm run approve for a person
  runner/quota.ts          quota guard: every call ever logged
  runner/review.ts decider.ts analyst.ts   ask the models in order with hand-over, retry once, fall back to the rules (the analyst: to its template)
  runner/cli.ts            npm run replay
  metrics.ts               scoring against labels
  live/service.ts          the engine as a service that outlives its process (P2)
  live/accounts.ts         the customers a service knows, and how rare a browser string is among their devices (P3)
  live/input.ts app.ts serve.ts   the live API (P3): strict checks, Hono routes, npm run live
  live/share.ts            sends the signals to Meko in the background, under hashed IDs (P4)
  live/desk.ts desk-app.ts what analysts see of a live service, and the desk's routes (P5)
  live/analysts.ts analyst-cli.ts   who may sign in and their sessions, npm run analyst (P5)
  live/log.ts meters.ts closing.ts   how it runs: the log, GET /metrics, a clean stop (P6)
  evaluation/              the README's results tables; rule-record.ts, what each rule did over the live runs (R9); and npm run load: a seed sent to a running live API (P6)
  server/                  M4: the dashboard's API (Hono): the run records, and a person's review of a draft
packages/dashboard/        M4–M5: React + Vite. model/ (pure view models, tested), figures/, pages/, ui/, styles/, and live/ (the desk's pages, P5)
knowledge/                 risk-rules.md (generated), fraud playbooks, step-up policy
Dockerfile compose.yaml    the live service as an image, and with a Postgres of its own (P6)
```

Dependencies only point downward: `types` ← `store` ← `agents` ← `learning` ← `signals` ← `runner` ← `live`, `server`/CLIs.

## 3. Event store (D4, P2)

Everything is in Postgres. `openDb(where)` opens it one of three ways, and the SQL is the same in all of them:

| `where` | What it is | For |
| --- | --- | --- |
| nothing | PGlite (Postgres compiled to WebAssembly), in memory: no install, no account, no network | A replay: each run gets a fresh one |
| a folder | PGlite, kept on disk. It survives a killed process, but maybe not a power cut, because PGlite never forces its writes to disk | A live service on a laptop |
| a `postgres://` URL | A Postgres server, through `pg`. It has to be a direct connection: a pooler that shares sessions would lose the lock below | Real data |

- **Migrations.** `store/schema.ts` holds the tables as numbered migrations, each applied once, in its own transaction. A released one is never edited. A database that a newer Tripwire has changed is refused.
- **One Tripwire per database,** held by a lock file beside the folder or an advisory lock on the server, since each keeps part of the state in memory too.
- **Not on Meko AMP.** K5 found it on the Free plan, capped at 0.5 vCPU, but OFF mode must make no Meko calls, and every history query would cross the network ([spikes](spikes.md)). Only a finished live run's decisions go there (R9, §6).

**No future data, by construction:** for each event, the runner first runs the agents against the store, *then* inserts the event. A query can therefore only ever see strictly earlier events. A test replays a stream and checks that no query result references an event at or after the one being processed.

| Tables | What they hold |
| --- | --- |
| `events` | Every stored event in replay order: the columns agents query, whether it's `refused`, what the agents found on it, and the full event in `body` |
| `signals`, `decisions`, `denials`, `artifacts` | What the engine wrote down (`runner/journal.ts`), in order. A denial holds the refused event too, since that's stored nowhere else |
| `review_log` | Who approved, rejected, proved, retired or reopened what, when and why, Tripwire included (P5). Lines are only ever added |
| `accounts` | The customers a live service knows (`live/accounts.ts`), as their app last described them |
| `device_accounts` | The accounts each device was on, and when it last was, kept by the statement that stores an event |
| `sharing` | The last signal Meko has confirmed (`live/share.ts`) |
| `locked_devices`, `locked_accounts`, `verified_devices`, `waiting_codes`, `codes`, `losses`, `cases`, `pattern_matches`, `boosts` | What the engine also keeps in memory (`SavedMap`): loaded when it opens, and saved by each call that changes it |

`pg` returns a `bigint` as a string, so no query returns an amount as it is, and counts are cast to `int`.

The history queries are named functions, so agents never write SQL:

| Query | Used by |
| --- | --- |
| `failedLogins(account, since)` | login: failure burst, failures then success |
| `lastActivity(account)`: the time and place of the latest successful client event, by its own time | login: impossible travel |
| `resetSince(account, since, channel?)` | login: after support reset; device: new after reset |
| `deviceSeenOnAccount(account, device)` | device: new device |
| `otherAccountsOnDevice(device, account, since)` | device: shared device |
| `smallCharges(account, since)`: count and distinct merchants under ₹50 | txn: card testing |
| `medianAmount(account)`: median and count of earlier transactions | txn: amount anomaly |
| `nearby(event)`: its account's events in the hour up to it, an earlier one from its device on the account if there is one, and that hour's failed logins with its browser string on any account | learning: what a closed case is measured on, and what a pattern is matched on |
| `upTo(event)`: every account's events in the 30 days up to it | learning: what a new pattern would have matched |

An event stopped by its own decision (a BLOCK or a failed step-up), or still waiting for its code, stays stored as an attempt, marked `refused`. The queries that ask what happened skip it: `lastActivity`, `deviceSeenOnAccount`, `medianAmount` and `resetSince`. The queries that count attempts keep it: `failedLogins`, `smallCharges` and `otherAccountsOnDevice`. Otherwise a refused payout from Bangkok would become the owner's last location.

**A flood can't slow these down, or hide the past from them (P4).** Each question has an index of just what it asks for, so 100,000 failed logins on an account neither hold up its next event nor bury the reset before them. Counts stop at 1,000. `nearby` takes at most 5,000 failed logins, and as many of the account's own events. `upTo` takes the newest 50,000 events. No synthetic stream comes near any of these limits.

## 4. Detection agents (A1–A6)

```ts
type Finding = { ruleId: string; type: SignalType; score: number; evidence: string };
type Rule = {
  id: string;                // "login.failure-burst", shown in traces and risk-rules.md
  type: SignalType;
  when: string;              // one human sentence with the thresholds, rendered into risk-rules.md
  fire(e: TripwireEvent, ctx: AgentContext): Promise<Finding | null>;
};
type Agent = { name: AgentName; handles(e: TripwireEvent): boolean; rules: Rule[]; contextRules: ContextRule[] };
type AgentContext = { history: History; profile(accountId: string): AccountProfile | undefined; uaShare(ua: string): number };
```

**Pipeline, per agent, per event:**
1. Run the base rules (history and profile only).
2. If the noisy-OR of the findings is ≥ 0.2 and the agent has a context rule, recall signals for the account and the event's device, IP and payee. In OFF mode that is only this agent's own signals; in ON mode it is everyone's, through Meko. Then run the context rules against them. Recalled signals feed nothing else, so an agent without a context rule never recalls: in ON mode each recall is a Meko search. Today only the support agent has one.
3. Keep every finding in the run record. Write a signal for each finding with score ≥ 0.4.

`noisyOr(scores) = 1 − Π(1 − sᵢ)`.

**Routing:** each event goes to its owning agent and, if it has client fields, to the device agent. The owners are: `login` and `password_reset` → login; `transaction` → txn; `support_contact` and `account_change` → support. `step_up_result` goes to no agent.

### Initial rules

Starting values, tuned on seed 42 only. The code is the source of truth: `knowledge/risk-rules.md` is generated from the rules' own `when` sentences (`npm run knowledge`), and a test fails if the committed file differs, so code and knowledge base can't drift (A5).

| Agent | Rule | Signal | Fires when | Score |
| --- | --- | --- | --- | --- |
| login | `login.failure-burst` | credential_stuffing | a failed login brings the account to ≥ 5 failures in 15 min | 0.6, or 0.8 at ≥ 10 |
| login | `login.failures-then-success` | failures_then_success | a successful login after ≥ 2 failures in the previous 30 min | 0.3 |
| login | `login.impossible-travel` | impossible_travel | a successful login whose distance from the account's last successful activity needs > 900 km/h | 0.7 |
| login | `login.after-support-reset` | login_after_support_reset | a successful login within 60 min of a password reset via support | 0.7 |
| device | `device.new-device` | new_device | a device that isn't in the profile and was never used on the account. Failed logins don't count, in either direction: they don't show the device got in. | 0.4, so it's shared: the support agent's context rule needs it |
| device | `device.shared` | shared_device | a device used by other accounts in the last 7 days | 0.5 for one other, 0.7 for two, 0.8 for three or more |
| device | `device.rare-ua` | rare_user_agent | a browser string on < 2% of the devices in all profiles | 0.2 |
| device | `device.new-after-reset` | new_device_after_reset | a password reset made from a new device, or a new device within 60 min of any reset | 0.6 |
| txn | `txn.card-testing` | card_testing | a charge under ₹50 that makes ≥ 3 such charges at ≥ 3 merchants in 30 min | 0.6 |
| txn | `txn.cash-out-after-testing` | card_testing | a charge of at least ₹10,000 within 60 min of ≥ 3 charges under ₹50 at ≥ 3 merchants | 0.8 |
| txn | `txn.high-value-new-payee` | high_value_new_payee | a transfer of at least ₹50,000 to a new payee | 0.5, or 0.6 at ≥ ₹1,00,000 |
| txn | `txn.payout-new-bank` | payout_new_bank | a payout to a new bank account | 0.4, or 0.6 at ≥ ₹50,000 |
| txn | `txn.amount-anomaly` | amount_anomaly | at least ₹10,000 and ≥ 5× the median of ≥ 3 earlier transactions | 0.4 |
| support | `support.weak-verification` | weak_verification | a reset or email-change request verified by KBA, or not verified; a failed check is its own case | 0.5 (KBA), 0.6 (none), 0.4 (failed) |
| support | `support.caller-mismatch` | caller_mismatch | the caller's phone isn't on file, or the registered phone calls from outside the home city | 0.3 unknown phone, 0.4 unknown and away, 0.2 registered but away |
| support | `support.sensitive-change` | sensitive_change | an email, phone, payout-method or 2FA change | 0.4 |
| support | `support.change-after-new-device` (context) | sensitive_change | a sensitive change within 60 min after a recalled `new_device` signal from a successful login on the account (signals carry their `eventKind`) | 0.6 |

Impossible travel compares successful activity only: failed attempts come from rotating proxies and don't place the user anywhere. A live event brings its place's coordinates (`geo.lat`, `geo.lon`). Without them, only the generator's nine cities have a distance (`shortcut:` comment in `agents/geo.ts`), and any other produces no finding. Places less than 100 km apart count as one, since an IP address says no more than that, and an event that arrives late is measured by the time between the two, whichever came first.

## 5. Runner (R1, R4, R6)

```ts
replay(seed): Promise<RunRecord>                                  // OFF mode; ON arrives in M2
replayStream({ seed, events, labels, accounts }): Promise<RunRecord>  // the same loop on any input, used by tests
```

1. `generate(seed)` builds the events, labels and profiles in process. The runner never parses the committed files, so there is no file trust boundary to validate.
2. Open the store. Build the profile lookup and the browser-string shares. Create one `LocalSignalStore` per agent (OFF mode).
3. For each event in order, the replay reports the losses due by then (R3), hands the event to the engine, and answers the code if the engine asks for one.
4. Score the run against the labels (`metrics.ts`, PRD §8), from what the engine refused.
5. Return and save the run record:
   ```ts
   type RunRecord = {
     runId: string; seed: number; meko: "off" | "on"; status: "ok" | "failed"; error?: string;
     startedAt: string; finishedAt: string; events: number;          // stored or refused
     findings: (Finding & { agent: AgentName; eventId: string })[];  // every finding, written or not
     signals: RiskSignal[];                                           // the written ones (score ≥ 0.4)
     decisions: Decision[];    // trigger, action, risk, the signals and rules used, reasoning, outcome, latency
     denied: Denial[];         // events refused after a stop, with the rule and the stop
     stepUps: StepUpResultEvent[];  // every one-time code: each STEP-UP's, and each asked at the door after a stop
     metrics?: Metrics;        // per chain, false positives, friction, loss prevented; only on a run that finished
   };
   ```
   `runId` = `<seed>-<mode>-<ISO time>`. Records go to `runs/<runId>.json` (git-ignored; demo runs get committed in M6).

**The engine (P1, `runner/engine.ts`).** The replay is one caller, and a live service is the other. Everything the engine decides on comes through these calls. It never reads a label, and only `expire` reads a clock, the database's (decision latency is only reported).

```ts
type Answer = "ALLOW" | "STEP_UP" | "BLOCK" | "REFUSED";
type Reply = { answer: Answer; action: Action; risk?: number; rules: string[]; reasoning?: string };  // action: what Tripwire decided, whatever its mode
type Engine = {
  handle(e: TripwireEvent): Promise<Answer>;                    // one event, in time order
  resolve(eventId: string, passed: boolean): Promise<Answer>;   // its one-time code was answered: what the app does with the event now
  lost(eventId: string, at: string): Promise<void>;             // the customer reported a payment that went through as money lost
  finish(): Promise<void>;                                      // no more events: the models' last batches are reviewed
  answerTo(e: TripwireEvent): Promise<Reply | undefined>;       // what the app does now with an event already handled, and why
  expire(minutes: number): Promise<void>;                       // codes nobody answered in that time: their events stay refused
  act(a: Act): Promise<void>;                                   // what a reviewer does: approve or reject a draft, retire a pattern, reopen a device's lock (P5)
  journal(): Promise<Journal>;                                  // everything written down so far
};
```

`handle` does three things:
1. If an earlier stop refuses the event (R2, below), record the denial and answer REFUSED: no agent sees it and it isn't stored. If the stop asks for a code first, answer STEP_UP.
2. Run each agent's pipeline, insert the event, then write its signals.
3. If it triggers a decision (C1), run the decision agent. A BLOCK stops. A STEP-UP waits for its code, unless the event passed one at the door: that one answers it.

**Modes (P4, `runner/modes.ts`).** `inMode(action, event, mode)` turns what Tripwire decided into what the app is told, at the door and on a decision alike. `enforce` passes it on, and is what a replay uses. `step-up` turns a BLOCK or a refusal into a code. `shadow` allows everything, so nothing is locked, no case closes on a stop, and a reported loss boosts no rule, since no code would ever undo it. A failed login never gets a code, in any mode. A decision that isn't acted on has the outcome `watched`: the event goes on, and counts as history.

Other events may come between a STEP_UP and its `resolve`. The code's answer is stored as a `step_up_result` event (`<event id>-otp`, at the event's own time). At the door, a pass verifies the device and the event goes on to step 2, and a failure stops and refuses it; a recovery code's answer also goes to the BLOCK's decision (`recovery`) and to its case. On a decision, the answer completes the decision's record and its trace turn, and a failure stops. Until then the event is marked `refused` in the store (§3): it hasn't happened yet, so it can't make its device or its payment part of the account's history.

A caller that got no answer may ask again: the same code answer returns the recorded result, and a loss counts once. These are a `CallerError`, and change nothing:
- a different answer to a code, or one that nobody waits for;
- a loss on anything but a payment that went through;
- an event whose ID is already on record for another one. Only its time may differ. Otherwise, whoever picks the IDs could replay a small allowed payment's ID for a large one;
- an act on something that isn't there: no draft, no pattern in use, or no failed code to try again.

A code nobody answers in time (`expire`) leaves its event refused. Its decision goes on record as `unanswered`, or its refusal at the door is written down. Nothing is locked and no case closes, because silence says nothing about who holds the phone. A replay answers every code at once, so it never happens there.

**Restarts (P2, `live/service.ts`).** Each call is one database transaction, which also saves what the call changed in the engine's memory. An event is therefore handled in full or not at all, and an engine opened on the same database carries on from the last call that was saved. `openService` runs the engine that way:
- Calls are handled one at a time, in the order they came, and an event sent twice gets its recorded answer.
- It knows only the customers it was told about (`account`), and an event on any other account is a `CallerError`.
- When a call fails, the service drops its engine, and the next call opens a new one from the database, as a restart would.
- It learns on its own, without Meko. Its decisions weigh the signals in its database: of those that count (72 hours), the newest 100 of each rule and score on each of the account, device, IP and payee. So a flood pushes out only signals like its own.
- It runs the rules alone. The AI agents' batches live only in memory, so a restart would lose them.
- Every caller hears within 800 ms (P4). A call that's still running then goes on to its end, so the same one sent again finds its answer. One that waited 600 ms for its turn is dropped before it starts: otherwise, a service with more calls than it can take would answer every one too late.
- A Postgres server can stop answering without closing the connection. A statement that takes 10 seconds closes it, and the next call opens a new one, after ending the old session on the server, which still holds the lock.

**Meko in the background (P4, `live/share.ts`).** With `TRIPWIRE_MEKO=on`, a loop beside the service sends each shared signal from the database to the datapack `tripwire-live`, oldest first, one at a time. No decision waits for it. `anonymous` replaces every ID with a keyed hash (HMAC-SHA256, 64 bits of it, under `TRIPWIRE_ID_KEY`) and leaves out the evidence. `sharing` moves on only once Meko has confirmed a signal, so a failure or a restart sends the same one again. That breaks the rule never to resend a `memory_add` (§6) on purpose: here a second copy under the same key does no harm, and a missing one would. Signals older than 72 hours are passed over, and the datapack is never emptied.

**The live API (P3, `live/app.ts`).** `npm run live` serves `openService` over HTTP on 127.0.0.1:8788. [The live API](live-api.md) is the guide for whoever calls it; a test sends its example and expects the replies it shows. What the guide doesn't say:
- **Checks come in this order:** the API key, the body's size (256 KB), JSON, then every field (`live/input.ts`). A message names the field at fault, and never what was in it.
- **IDs are only ever IDs** (`[A-Za-z0-9][\w.:-]{0,63}`), so free text can't hide in one, and none can be mistaken for two where the engine joins them with a space or a slash.
- **Keys** are compared by hash, in constant time.
- **A `CallerError` is a 409.** Any other failure is a 503: the caller sends the request again, and about an event the body says what to do meanwhile (`withoutAnswer`). The log names the route and the error, and never a path, since that can hold a customer's ID.
- **Codes** older than 30 minutes are expired once a minute.

**The desk (P5, `live/desk-app.ts`).** The same process serves it on 127.0.0.1:8789, once `TRIPWIRE_ANALYSTS` names someone. [The desk](desk.md) is the guide for whoever uses it. What the guide doesn't say:
- **Every route under `/desk` but signing in needs a session,** and `POST /desk/acts` a reviewer's. The act is logged under the session's name, whatever the page sends.
- **The session's cookie** is `__Host-tripwire`: only over https (or on this computer), out of reach of scripts, and never sent with another site's request. On top of that, a POST has to be JSON, which another site's form can't send.
- **The pages** are the dashboard's own, built as `live.html`. They load nothing from anywhere else (the content security policy says so).
- **A page asks for a slice** (`live/desk.ts`): some events, with everything on record about them, straight from the database. `asRun` hands it to the replay's views as a run without labels, so a live decision is drawn as a recorded one is. It's read again every 15 seconds while someone's looking.
- **Reads wait their turn behind the events,** and the events behind them, so each takes a fixed number of queries, and lists only the newest 100 of anything (the log, 200).
- **Passwords are made, not chosen:** 160 random bits, kept as a SHA-256 hash and compared in constant time. That's why tries aren't limited.

**Running it (P6).** [Running Tripwire](running.md) is the guide for whoever looks after it. What the guide doesn't say:
- **The image** has the engine compiled to JavaScript (`npm run build -w @tripwire/engine`), the desk's pages and the runtime packages. `.dockerignore` lets in only what it's built from, so no key, run record or database can get in. Without a `DATABASE_URL` it fails at the start, on purpose: a database inside a container would be gone with it.
- **The log** (`live/log.ts`) is one JSON object a line. An error is logged by its message and stack alone, since its other fields can hold a value from the database, or the database's own address with its password.
- **`GET /health`** asks the database for real, in its turn behind the events, so it's late when they are. It needs no key, so everyone who asks at once shares one turn.
- **`GET /metrics`** (`live/meters.ts`) writes Prometheus' text format by hand, which saves a package. Its labels are routes, statuses, answers and actions, so there are only ever a few hundred series, and none is about a customer.
- **A stop** (`live/closing.ts`) answers what's being asked, then closes every connection. Node's own `close` waits for whoever keeps sending, for good.

**Failure policy:**
- **Input is validated before anything is scored.** Timestamps must parse and never go backwards; equal times keep their input order. Every account needs a profile, and every event a label (the runner answers step-ups from them).
- **Results are published only after the event is stored.** An event's findings and signals are staged, the event is stored, and only then do they reach the record and the signal store. A failed insert therefore leaves nothing from that event behind.
- **Any error stops the run** (a live service carries on, as above). That includes opening or closing the store. A record with `status: "failed"` and the first error is still written.
- **No silent fallback.** A run never falls back from ON to OFF, because that would corrupt the comparison.

`--meko off` makes no Meko calls. `--meko dry` runs the ON pipeline against `meko/dry.ts` and reports the calls a live run would make. `--meko on` runs that dry pass first, then the quota guard, then the live run, and appends what it sent to `runs/quota.jsonl`. An ON run prints one progress line per simulated day: a logger module wasn't needed.

## 6. Later milestones: contracts to honor

These are fixed now so that earlier code doesn't box them in; each lands in its own PR.

- **Config (M0):** `config.ts` reads `process.env` once, after `process.loadEnvFile()` when `.env` exists (Node built-in, no dotenv). Variables:
  - `MEKO_API_KEY`: required for ON mode
  - `MEKO_MCP_URL`, default `https://mcp.mekodata.ai/mcp`
  - `MEKO_API_URL`, default `https://api.mekodata.ai/api/v1`
  - `MEKO_DATABASE_URL`: the address of AMP (R9), a `postgres://` URL with its password. Optional. Whatever its `sslmode` says, the server's certificate is checked, against `sslrootcert=<file>` when the address names one

  A missing or malformed value fails at startup with a message naming the variable, never its value. Both URLs must be https. The key is never logged.

  `npm run live` (P3–P6) reads seven more:
  - `TRIPWIRE_API_KEYS`: required, comma-separated, each at least 32 characters
  - `DATABASE_URL`: a `postgres://` URL, or a folder relative to the repo root. Default `live-db`
  - `TRIPWIRE_MODE`: `shadow`, `step-up` or `enforce`. Default `shadow`
  - `TRIPWIRE_MEKO`: `on` or `off`. Default `off`, and only `on` needs `MEKO_API_KEY`
  - `TRIPWIRE_ID_KEY`: the key for the hashed IDs Meko gets, at least 32 characters. Required when `TRIPWIRE_MEKO` is `on`
  - `TRIPWIRE_ANALYSTS`: who may sign in to the desk, comma-separated, each entry as `npm run analyst` prints it (`name:role:hash`). Without any, there's no desk
  - `TRIPWIRE_HOST`: the address it listens on. Default `127.0.0.1`, this computer only; the image sets `0.0.0.0`

  The working datapacks have fixed names (`tripwire-signals`, `tripwire-patterns`) and are looked up by name with `GET /datapacks?name=…`, so no datapack IDs need configuring.
- **Meko client (M0):**
  - MCP through `@modelcontextprotocol/sdk` (`StreamableHTTPClientTransport`). REST through `fetch`.
  - Both send `Authorization: Bearer` and `User-Agent: tripwire/<version>`, with a 10 s timeout. REST refuses any URL outside the API base, so the key never reaches another host. The knowledge-base upload's POST to storage (M1) is a separate request, sent without it.
  - **Retries depend on the operation**, because a write whose response is lost may still have been saved, and `memory_add` stores duplicates:

    | Operation | On 429 | On anything short of a clear refusal (a 5xx or JSON-RPC internal error, a timeout, a network error, an answer that can't be read) |
    | --- | --- | --- |
    | Reads: searches, gets, lists, document status | Retry | Retry |
    | Idempotent writes: `artifact_put` (keyed by content hash), datapack create (a repeat returns 409), `conversation_create` with a `session_id` and `conversation_add_message` with a `seed` (a repeat returns the same ID and stores nothing new, K10) | Retry | Retry |
    | `memory_add` | Retry (the request was refused, not processed) | **Look first, then resend.** A receipt without a memory ID (`results[0].id`) is the same unknown outcome. Look for the signal's stable key (event ID + rule ID, in its text and metadata) in `memory_get_all`, which spends no search quota, a few times over about 5 s (K1 found a write on the first search, 1.1 s after it returned, in its one sample). A hit confirms the write. After a miss, send it again, 3 times in all, then record the run as failed and stop. The first write may still arrive later, and that's harmless: recall and the R8 audit trust only the ID this run got back, so a copy is ignored, then deleted. |
    | `memory_promote` (or REST `POST /promote-memories`) | Retry | Check the promoted list for the ID first; promote again only if it's absent. A repeat is harmless: it returns the ID in `not_found_ids` (K4). |

    Conversation writes always carry their dedupe key, so a retry stores nothing new. `seed` is the run ID plus the event ID (or the ledger day). `session_id` is a 32-hex hash of the run ID and the case key: Meko's docs say a hex `session_id` becomes the conversation ID unchanged, so the ID is known before the call (confirmed on 2026-11-24, K10). A retry still has a side effect: Meko may extract a memory from each call it accepts (K10's two sends of one turn left two), and hygiene deletes them. When all 3 attempts fail, the outcome is unknown, and the recovery depends on the write:
    - `conversation_create`: `conversation_get` on the known ID shows whether the conversation exists. If it doesn't, or that can't be checked, the run is recorded as failed.
    - `conversation_add_message`: a turn counts as written only with Meko's receipt, `{ status: "accepted", message_id, conversation_id }` for the same conversation (K10). After an unknown outcome or any other answer, a cut-off one included, the runner waits about 10 s for the background write and looks for the turn in that conversation with `conversation_get`. Found, the write is done. Not found, the run is recorded as failed, because C4 needs every trace. `conversation_create` likewise needs its session ID back, or the conversation found by that ID.

    Retries use 3 attempts with exponential backoff and jitter (0.5 s → 4 s). They honor `Retry-After`, in seconds or as an HTTP date, over MCP too: the SDK drops a 429's headers, so the client reads them first. A wait longer than 60 s isn't shortened: the error is surfaced instead. Only a clear refusal fails at once: a 4xx other than 429, a JSON-RPC error other than an internal one, or a tool that answered with an error. Two of those errors are temporary failures inside Meko, `lookup_failed` and `langfuse_unavailable`, so they count as a 503 and are tried again after 5 s. Anything else may have been applied, including a success whose body can't be read and a `write-once` answer that isn't a JSON receipt. `meko/retry.ts` holds the policy: callers name the operation (`read`, `idempotent`, `write-once`), and a `write-once` call whose outcome is unknown throws `UnknownOutcomeError` instead of being resent.
  - Every response is checked by a type guard before use. An unexpected shape is an error, not a guess. So is an answer that carries `error`: Meko reports some failures inside a successful answer, such as `{"error": "conversation_id_required"}`.
  - Every call is counted for the quota ledger (R7).
- **ON signal store (M2, `signals/meko.ts`):** `memory_add` with `agent_id`, one line of text naming every entity, and metadata (stable key, entities). A rule's signal goes under the run conversation. A model's goes under the run's AI-signals conversation, opened at the first one, which no search reads: beside the rule signals, model signals took over 90% of the results, whatever the event (spike, 2026-12-05). Recall uses `memory_search` with `run_id` set to the run conversation and a limit of 50, so a run only sees its own rule signals (K2). A result counts only if all three hold:
  - its ID was written by this run (provenance, R8);
  - it names the same entity, since the search also returns unrelated rows above its 0.2 similarity floor;
  - it falls inside the 72-hour window.

  An event gets at most one memory search, made when an agent or the decision agent first needs it, and shared by all of them: in ON mode they all see the same signals, so they would ask the same thing. The signals written on the event itself are added locally. The search carries the account's case conversation as `conversation_id`, so the portal shows it in that case's trace (K11). Every search becomes a `Retrieval` record (C3).

  **A7, waiting for new signals,** happens where it matters: when a search misses a signal this run wrote in the last 30 s that the event should see, it's repeated after 2 s and then 4 s. A miss after that is recorded as `timedOut` and the run goes on. An older miss is the search's ranking, not indexing, so it isn't retried. On seed 42 the dry run makes 273 memory searches.
- **Hygiene (M2, R5, R8):** an ON run starts by deleting every memory of the four detection agents and of `tripwire:decision` in its datapack (`memory_delete_all` per agent, repeated until `complete`). Meko extracts a memory from each trace or ledger turn's user input within about 30 s, under the conversation's agent ID (K6), and a retried call can be extracted again (K10). So the run ends by waiting at least 60 s after its last conversation call, retries included, and then deleting `tripwire:decision`'s memories again. The R8 audit then lists every memory in the datapack, deletes any this run didn't write, and lists again. Anything left fails the run, and so does a listing that misses any signal the run wrote, since it can't vouch for the rest. The decision agent writes turns but never writes memories of its own. The audit also runs after a failed run: the run keeps its first error, and `record.audit` says whether the cleanup passed.

  **One live ON run at a time per signals datapack,** because each run starts by emptying it. The CLI takes a lock file in the system's temp folder before the first delete and releases it at the end; a lock left by a crashed process is taken over. A run on another machine isn't seen by the lock, but the audit fails a run whose own signals another run erased.
- **Decision agent (M2, `agents/decision.ts`, pure):**
  - Triggers per C1: every account change (email, phone, password, payout method, 2FA), password reset, transfer and payout, a card charge of ₹10,000 or more, and any event with a signal ≥ 0.7. Everything else is allowed without review, with a one-line reason.
  - It sees the signals its mode allows, through the same `SignalStore`: in OFF mode only the owning agent's, earlier and on the event itself; in ON mode everyone's. Earlier ones are already filtered to the same account, device, IP or payee within 72 h.
  - Risk is the noisy-OR of the strongest signal per type. A tie goes to the newer signal, then the lower event ID, so the input order never changes a decision.
  - Policy: ≥ 0.8 BLOCK, 0.5–0.8 STEP-UP, else ALLOW. `capAction` holds the caps, for the rules' decisions and the model's alike. A BLOCK needs the rules' own signals to reach 0.8, without a boost after a loss (L7), a pattern on probation (L6) or signals that only an IP address links to the event (`policy.ip-cap`: a mobile carrier puts thousands of customers behind one), and counting only the ones since the device last passed a code on the account (R2), else it's a STEP-UP. A BLOCK that clears all of those is still a STEP-UP on a device in the profile (C2). That check comes last, so its cap means the rules' own evidence is at BLOCK level, and a model can't allow the event then either. A STEP-UP that uses a model signal needs the rules' own signals to reach 0.5, or a model signal of 0.7 or more, else it's an ALLOW. `knowledge/step-up-policy.md` states the same numbers, and a test checks it.
  - In rules mode the reason is a template over the decision record, so nothing is generated text. In llm mode it's the model's own reasoning, plus the cap's sentence when one applied. `rulesApplied` lists the rules behind the signals used, then the policy rule (`policy.block`, `policy.step-up`, `policy.allow`, the cap that lowered it: `policy.<cap>-cap` for each `Cap`, or the floor: `policy.block-floor`).
  - **Traces (`runner/trace.ts`):**
    - Each account gets one case conversation per run, opened at its first Meko call (`session_id` = hash of the run ID and `case:<account>`). `conversation_create` isn't counted in the quota (K8).
    - Each STEP-UP and BLOCK gets its own turn in the case (C4): the decision record as output, the reasoning, and a plan that ends with the outcome. Before it, two `knowledgebase_search` calls in `tripwire-patterns`, filed under the case, fetch the playbook passage and the policy passage it quotes (C3). The policy passage must come from `step-up-policy.md` and the playbook passage from one of the playbooks, by the document IDs the CLI reads before the run (`knowledgeDocuments`), and never from a learned pattern. A passage no search returned is listed in the decision's `missingQuotes`, and the CLI reports it. ALLOWs get no quotes.
    - Every other event goes into the daily allow ledger, one line each with its reason, signals and searches (C5): unreviewed ALLOWs, reviewed ALLOWs with their risk, events refused after a stop with the rule, and each code a stop asked for at the door, with its result. Each search is spelled out: its tool, how many results it returned, and the memory IDs it used. `record.retrievals` keeps every search of the run, those for events without a decision included. A day is sent when the next one starts, in parts of at most 12,000 characters (K10 stored 13,149 whole). Seed 42 needs 53 conversation messages in all.
    - Every turn's user input is one of two fixed lines that state no facts (R8).
- **Dry run (M2, before the first ON run):** `--meko dry` runs the whole ON pipeline against an in-process stand-in for Meko (`meko/dry.ts`) and reports the conversation calls and searches the run would make. The stand-in answers with the shapes the live API gave in the week-1 checks, searches by ideal keyword match, and mines a memory from each turn as Meko does (K6), so the audit runs too. The quota guard and the PRD §9 ceiling are checked against these measured numbers, not estimates.
- **Outcomes (M2, `runner/outcomes.ts`):** R2 and R3. The replay answers a step-up from the labels: the owner passes and an attacker fails. A stop (a BLOCK or a failed step-up) locks the device that triggered it on every account (`lock.device`). A lock from a BLOCK is open until a code answers it: when the device comes back to that account, except with a failed login, it gets one recovery code (`lock.recovery`). A pass unlocks the device everywhere, and a failure closes the lock for good. `passedAt` remembers when a device last passed any code on an account, and `capAction` won't BLOCK on the rule signals up to then (`policy.answered-cap`): without that, the signals behind a mistaken BLOCK would block the owner again at the event whose code they had just passed. A stop also makes the account ask for a one-time code before payments, password resets and account changes from any device outside its profile that hasn't passed a step-up on it (`lock.unverified-device`); the devices that passed one are the "verified history". The owner passes, and the event goes on. An attacker fails, which is a stop like any failed step-up: that device is locked on every account, and the event is refused under `lock.unverified-device`. One code per event: a STEP-UP on an event that passed its code at the door is answered by it. Friction counts the legit events that got a code, from either. An event refused by a lock is never scored or stored, since the app turns it away at the door. An event stopped by its own decision was scored and stored before its decision, so it's marked `refused` in the store (§3). Prevention is computed from what the runner refused (PRD §8): a chain is prevented when its takeover event was refused, and stopped at the phase of its first refused event.
- **Quota guard (M2, `runner/quota.ts`):** every ON run appends what it sent to `runs/quota.jsonl`, in the same line shape as the spike's `runs/spike/attempts.jsonl`. The guard adds up every line of both logs into the three counters Meko caps (K8): conversation messages, memory searches and KB searches. An ON run refuses to start, before it connects, when the dry pass's counts plus 25% break PRD §9's per-run ceiling (120 conversation messages, 800 searches) or don't fit what's left of the Standard tier's 10,000, 5,000 and 5,000. `shortcut:` the limits are hard-coded, and the guard counts every call ever logged, while Meko counts per calendar month (its Usage page, 2026-12-11); so it refuses runs that would fit.
- **The rules' record (R9, `evaluation/rule-record.ts`):** `npm run replay` files a run's decisions once its record is saved: a live run's in AMP, a dry run's in a PGlite that's then thrown away, and an OFF run's nowhere.
  - **Tables:** `runs` and `decisions`, through `openDb` with migrations of their own. A decision keeps the rules it weighed with their scores, and the conversation that holds its trace. Filing a run twice changes nothing.
  - **The question** (`npm run rule-record`): each seed counts once, by its newest run with the rules agents. A rule is needed for a code when the risk without it, `1 − (1 − risk) / (1 − score)`, is under the step-up threshold. A stop is a failed code or a block.
  - **Failures:** the run is over and saved by then, so one that can't be filed says why and how to file it later. Its exit code and its record stay as they are.
- **Learning loop (M3):** L1–L4 exactly as the PRD states.
  - **Cases (L1, `runner/cases.ts`):** a learning run closes at most one case per account: at its first stop on a successful login or a payment or credential change, or when money leaves it. A stop on a failed login closes none, since the password check had already refused that login. Money leaving is reported by the world a simulated day after a payment goes through, as a chargeback would be, from the labels the agents never see. Code measures the case (`learning/indicators.ts`) in the hour up to its closing event: the browser string and its share of known devices; the failed logins sharing it on any account, when they reach the pattern alarm's thresholds; whether the device is new to the account; the payees, and which are new; and the account's events in order.
  - **The analyst (L1):** it picks the indicators that define the pattern, only from those measured, and writes the incident report. With `--agents rules` it's a template that takes every indicator setting the case apart (a rare browser string, a spray, a new device, a new payee) or else the sequence. With `--agents llm` it's the decision models, Gemini first, and the template when none gives a valid draft. Code then lists the events on other accounts, up to the close, that the pattern would have matched, which the approver sees (L3).
  - **Artifacts (L2):** the draft (JSON: the case, the pattern's keys with every measured value, its matches) and the report (Markdown) go to the run's patterns datapack with MCP `artifact_put`, under the case conversation. The record's case keeps each one's SHA-256, Meko's `content_hash`, which `artifact_get` fetches ([artifacts check](spikes.md#other-things-learned)).
  - **Approval (L3, L4, `runner/cases.ts`, `runner/promote.ts`):** the tracker gets the two outcomes the app would see for itself, never a label: whether an event's code was passed (`code`, read from the run's `stepUps`), and that a payment that went through was reported lost (`lost`). A failed code at the closing event, or the reported loss, confirms the case, and Tripwire approves its pattern as the case closes. It doesn't when an event the pattern would have matched came from a device that has passed a code on its account (that's an owner), or when the pattern counts on a sequence that would have matched any other account's event: a sequence is weak on its own, and ordinary customers follow some of them. A case that closed on a BLOCK waits for its device's recovery code (`recovered`): a failed one approves the pattern the same way, and a passed one rejects the draft as Tripwire. Every other draft waits, with the reason in the record (`waits`), for a person: `npm run approve -- <run record> <account> [--reject]`, on a live run's record. Each review files a new version of the draft (L2).
    - **Standing (L6):** a pattern approved by evidence starts on `probation`. One a person approved starts `proven`, or on `probation` too if it would have matched events on other accounts. The code at an event the pattern matched answers for it: a failed code proves it (`provenBy`), and a passed one retires it (`retiredBy`). A proven pattern's match is blocked, so there it's the recovery code that answers. Each change files a new version of the draft. A retired pattern isn't recalled, and the signals it raised no longer count in a decision (`counts`).
    - Approving runs K4's flow in the run's patterns datapack: an approval conversation with no turns (`session_id` = hash of the run ID and `approval:<account>`), `memory_add` linked to it, `memory_promote`, then the memory found in the promoted list by its conversation. Meko lists conversation IDs with dashes.
    - Promotion is tried up to three times, after 0, 5 and 20 s, since a memory without its embedding yet comes back in `not_found_ids`.
    - Approving again finds the same conversation: a pattern promoted there is left as it is, and one added but not promoted is promoted rather than added twice. A `memory_add` whose answer was lost is looked for there, and sent again only if it's missing.
    - The memory reads `[pattern] Approved attack pattern from case <account> …`: the draft's title, the facts behind the picked indicators, and their values as JSON at the end. It holds no label or chain ID.
  - **Recall (A6, `learning/recall.ts`, `runner/cases.ts`):** a pattern comes back by the indicator that can find it again:

    | By | The agent that looks | At | Code's check |
    | --- | --- | --- | --- |
    | browser string | device | a successful login whose string is on fewer than 2% of known devices (where `device.rare-ua` fires) | `matchesLogin`: the same string, a spray like the pattern's in the hour before, and a device new to the account, where the pattern has them |
    | payee | txn | a payment to a new payee | `matchesPayee`: a payee in the pattern that was new in its case too |
    | sequence | the event's own | a payment or credential change that's the last step of an approved pattern's sequence | `matchesSequence`: the account's last hour holds the steps in order, ending here, with the pattern's browser string and new device, where it has them |

    - Each is a `knowledgebase_search` of the run's patterns datapack (limit 10, filed under the case), made only while the run holds an approved pattern of that kind that isn't retired. They're asked in that order, and the first match is the event's. Seed 42 makes 7 by browser and 24 by payee.
    - Only hits from memory are patterns (K3). One counts only if this run approved it and hasn't retired it, found by its memory ID, as a signal counts only if this run wrote it (R8). The search's record lists the patterns it returned and the one used.
    - The approver's count uses the same checks, so it says what the pattern would have done.
    - A match is that agent's `pattern_match` signal (0.9), naming the pattern's case and memory. Its rule is `<agent>.pattern-match` when the pattern is proven, which it prefers, and `<agent>.pattern-probation` when it isn't. Code measured it, so it counts with the rules' signals. On probation it can't BLOCK: `policy.probation-cap` holds the action at STEP-UP unless the other rule signals reach 0.8 without it. `knowledge/step-up-policy.md` states the rule (C2). It runs in the runner, not as an agent's rule, since agents can't import `learning/`.
  - **Boosts (L7, `runner/boosts.ts`):** when the world reports a loss, each rule with a signal on the account's events in the hour up to the payment gets a boost of 0.2, one at a time per rule. A pattern match and a model's signal get none.
    - `weigh` adds the boost as a decision gathers its signals. The signals themselves, and what's stored in Meko, stay at the rule's own score.
    - A BLOCK never counts a boost (`policy.boost-cap`).
    - When a passed code answers a STEP-UP that the same signals would have allowed at their own scores (`boostsBehind`), the boosts behind it are undone.
    - The record lists every boost with its loss and the event that undid it (`boosts`), and a decision keeps the boosted scores it weighed (`boosted`). A run without learning boosts nothing.

  Each pattern gets its own approval conversation, a `memory_add` linked to it, `memory_promote`, and confirmation in the promoted list (K4). Patterns are found with `knowledgebase_search`; a hit with `metadata_filters.source: "memory"` is a learned pattern, and anything else is a playbook passage (K3). A promoted pattern can't be deleted (K7), so each evaluation run starts from a fresh patterns datapack (R5). A learning run (`--learning on`, the default with `--meko on` or `dry`) creates `tripwire-patterns-<UTC second>` with `POST /datapacks`, uploads `knowledge/`, waits until every file is indexed, and quotes from it. Its record names the datapack. Before the run, a `knowledgebase_search` probe must find no learned pattern there. `--learning off` uses `tripwire-patterns` and learns nothing.
- **Dashboard (M4, `server/`, `packages/dashboard/`):**
  - **Server:** `npm run serve` binds Hono to 127.0.0.1:8787 and refuses any other host name (DNS rebinding). `GET /api/runs` lists `runs/*.json` with their headline numbers. `GET /api/runs/:id` returns the record and the stream rebuilt from its seed with `generate`, gzipped. `POST /api/runs/:id/cases/:account/review` is a person's approval or rejection of a draft (L3): same-origin JSON only, on a live learning run's record, through `reviewDraft`. It's the only server path that calls Meko.
  - **Playback (R1):** the feed plays a recorded run back, so there's no paced CLI mode and no SSE. It shows the run's real decisions, calls nothing, and works the same in the static demo (U7).
  - **Types only from the engine:** the page imports the engine through `src/engine.ts` with `import type`, and ESLint enforces it, so no engine code and no key reaches the browser. The engine values it shows (`BLOCK_AT`, `STEP_UP_AT`, the policy wording) are copied, and a test holds them equal.
  - **Views are pure functions** in `src/model/`, tested on a dry learning run of seed 42 that the test builds (run records are git-ignored).
  - **The trace link (C4):** a live decision names its case conversation. With `VITE_MEKO_PORTAL_URL` set to the portal's Observe link (with `?project=`), the decision page links the trace with `&session=<conversation>`. Vite reads only `VITE_` names, from `packages/dashboard/.env*`, so the keys in the root `.env` can't reach the bundle.
  - **Look:** dark only, Geist and Geist Mono self-hosted, and no UI kit, chart or animation library. A risk is a shape and a word as well as a color (PRD §9). Motion follows `prefers-reduced-motion` until the person picks.
  - **Patterns, metrics and replay (M5):**
    - **Patterns (U4, L3):** a learning run's cases as a person reviews them: the drafts waiting and why, the library with who approved each pattern, on what evidence and where it stands (L6), and the rejected drafts. A pattern's reuse is read from the record: the pattern searches whose `returnedIds` name its memory, and the events whose search used it (`usedIds`). Below them are the rules a loss boosted, and the passed code that undid each boost (L7). Approve and Reject call the review endpoint only on a live learning run's record (`reviewable`, the server's own rule); elsewhere they're disabled, with the reason. After a review the page fetches the record again.
    - **Metrics (U5, G5):** `pairOf` pairs a run with a finished run of the same seed and agents on the other side of Meko. A run with Meko pairs with the newest OFF run. An OFF run pairs with the newest learning run, else the newest run with Meko. FIG 2's Meko-off chips use the same finder. Each side's numbers are its own `record.metrics`. Latency is the nearest-rank p50 and p95 of the decisions' `latencyMs`. A run with no pair shows its own side and the command that makes the other.
    - **Replay (U6):** the feed's chapters are each chain's stop (its first refused event) or takeover (the first event of the phase that went through), and, on a learning run, each approval of a pattern that a later event matched, at its review time. A chapter moves the playhead there and pauses, and a polite live region says where it went, since focus stays on the chapter. On the strip, a chapter closer than a mark's width to the newest one on its row hangs a row lower, measured at the strip's width. The feed links the paired run's feed. The nav's run picker switches between recorded runs on every page.
  - **Static demo (U7, M6):** `npm run build:demo` builds the dashboard with `--mode demo`, then `npm run export-demo` (`server/export.ts`) runs the server app over `recorded/` and saves its own answers as `dist/api/runs.json` and `dist/api/runs/<id>.json`, which a demo build reads in place of the API. So the demo's JSON is the API's, with no server and no Meko behind it, and the review buttons stay disabled, with the reason. `recorded/` holds the committed run records, copied unchanged from `runs/` and checked for keys first. The Pages workflow deploys `dist` on every push to main, and CI runs the same build.

## 7. Testing

| Level | What | Where |
| --- | --- | --- |
| Unit | Each rule, positive and negative, against a PGlite store seeded with a few events | `agents/*.test.ts` |
| Unit | Store queries, including the no-future-data property | `store/store.test.ts` |
| Unit | The database: a transaction is all or nothing, what a folder keeps, one Tripwire at a time, a newer version refused | `store/db.test.ts`, `store/lock.test.ts` |
| Unit | `noisyOr`, routing, risk-rules rendering matches the committed file, the step-up policy states the code's thresholds | `agents/agents.test.ts`, `knowledge/render.test.ts` |
| Unit | Decision triggers, policy, caps, tie-breaking, reasoning; metrics from refusals | `agents/decision.test.ts`, `metrics.test.ts` |
| Unit | Locks: who is refused, who gets a code, and what a passed or failed one changes | `runner/outcomes.test.ts` |
| Unit | The engine driven by hand: a code answered after other events, an event that hasn't happened until its code is passed, one answer per code, a code nobody answers, an ID used for two events, and what each mode acts on | `runner/engine.test.ts` |
| Integration | The live service ends as an unbroken one does when it's killed mid-stream, when its database fails at any statement, when its engine is reopened every third call, and on a Postgres server that drops the connection; callers hear in time while a database hangs | `live/service.test.ts` |
| Integration | Sharing with Meko, against a stand-in that's cut off, hangs, or is away for days: no signal is lost, no decision changes, no ID or sentence gets out | `live/share.test.ts` |
| Unit | What the live API takes and refuses, and that no message repeats what was sent | `live/input.test.ts` |
| Integration | Seed 42 over HTTP, every call sent twice at once, gets a dry learning replay's decisions; keys, statuses, what a 503 says to do meanwhile, and the guide's example | `live/app.test.ts` |
| Integration | The live API as whoever runs it sees it: what the metrics count, the health check, the log's lines, and a stop while apps go on sending | `live/app.test.ts` |
| Unit | The desk: every route without a session, every change as a viewer, how sessions end, and what it takes and refuses | `live/desk.test.ts` |
| Integration | The desk's slices on seed 42: each page has every event, signal, case and customer it speaks of, and the views draw it | `live/desk.test.ts`, `packages/dashboard/src/live/live.test.ts` |
| Unit | The agents, the learning loop, the engine and the live service can't import ground truth | `lint.test.ts` |
| Unit | Learning: what a case measures, what a pattern matches, who approves it, what proves, retires or rejects it, and a rule's boost and its undoing | `learning/*.test.ts`, `runner/cases.test.ts`, `runner/boosts.test.ts` |
| Integration | OFF replay of seed 42: completes, writes the planted scenarios' expected signals, stops each chain where the design's OFF column expects; locks and step-ups on a hand-built stream | `runner/replay.test.ts` |
| Generator | Determinism, size, chains, no attack-only values, traveler fixture, CLI | `generator/generate.test.ts` (done) |
| Unit | Which signals a live service's decision sees, and that a flood can't bury the others | `signals/stored.test.ts` |
| ON mode | The ON store, trace recovery after a lost answer, the R8 audit, the ledger, the quota guard, and a dry replay of seed 42, all against the stand-in | `signals/meko.test.ts`, `runner/trace.test.ts`, `runner/quota.test.ts`, `runner/replay.test.ts` |
| Integration | What each rule did over the held-out live runs is what `docs/results.md` says, which runs count, and where OFF, dry and live runs are filed | `evaluation/rule-record.test.ts` |
| Live | ON mode against real Meko is run by hand (`--meko on`), never in tests or CI: it needs the key and spends quota. | |

Tests run with `node:test` through `tsx --test`; there is no test framework dependency. The tests on a Postgres server run when `TEST_DATABASE_URL` names one where they may create databases, as in CI, and are skipped otherwise.

## 8. CI and quality gates

GitHub Actions on every push to `main` and every PR, Node 22 and 24:
1. `npm ci`
2. `npm run lint`: ESLint, with complexity ≤ 10 and the agent import boundary
3. `npm run typecheck`
4. `npm test`, with a Postgres 18 server for the live service's tests and the rules' record's
5. `npm run build` and `npm run build:demo`
6. The committed `data/` matches `npm run generate` (`git diff --exit-code`). `knowledge/risk-rules.md` is checked by a unit test.

Beside that (P6):
- **The image:** `docker compose up --build --wait`, then `npm run load` against it, then a stop. Any failed request, an answer time over PRD P4's, a stream in which nothing was stopped, an exit code other than 0, or a customer's ID in the log fails the job.
- **Security,** also every Monday: CodeQL over the code and the workflows, and `npm audit` over the runtime packages, which fails from "high" up. CodeQL's rule against fast password hashes is off, because the desk's passwords are random and can't be guessed (§5, the desk).
- **Dependabot** proposes updates once a week, one pull request for each kind of package where it can.

TypeScript stays on 6.0.x until typescript-eslint supports 7 (it needs the TypeScript JavaScript API, which 7.0 dropped). Node 20 reached end of life in April 2026, so the floor is Node 22 (`engines`).

**Done means:** CI is green, new logic has tests, the PRD requirement IDs are named in the PR, docs are updated when behavior changes, and the diff has no secrets or real customer data.

## 9. Git workflow

- **Branches:** `feat/…`, `fix/…`, `docs/…`, `chore/…`, one feature each. Commits follow Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `refactor:`).
- **PRs:** one per branch, filled from `.github/pull_request_template.md`. A PR that depends on another is stacked on it: its base is the earlier branch, so its diff shows only its own work.
- **Merging stacked PRs:** merge bottom-up with **"Create a merge commit"**. GitHub then retargets the next PR to `main` and its diff stays clean. Squash or rebase would make later PRs show earlier work again.
- **`main`** is always green. It's worth protecting in the repo settings: require the CI check and a PR.

## 10. Delivery sequence

| # | Branch | Scope | Requirements | Base |
| --- | --- | --- | --- | --- |
| 1 | `docs/engineering-spec` | This document | | `main` |
| 2 | `chore/ci` | ESLint (complexity, agent boundary), CI workflow, PR template, TypeScript 6.0, Node ≥ 22 | §1, §8 | `docs/engineering-spec` |
| 3 | `feat/event-store` | PGlite store, schema, history queries, no-future-data test | D4 | `chore/ci` |
| 4 | `feat/detection-agents` | The four agents and their rules, `risk-rules.md` rendering, fraud playbooks, step-up policy text | A1–A6, C2 (text) | `feat/event-store` |
| 5 | `feat/runner-off` | Local signal store, replay loop, run record, `npm run replay`, OFF integration test | R1, R4, R6 | `feat/detection-agents` |
| 6 | `feat/meko-client` | Config, MCP and REST clients with the retry policy, spike script for K1–K11 | M0, K9 | `main` |
| 7 | `docs/meko-spikes` | K1–K11 answers in `docs/spikes.md`; spec, design and API notes updated to match | K1–K11 | `feat/meko-client` |
| 8 | `docs/week1-followups` | K7, K8 and K11 answered in the portal; search quota corrected; M0 and M1 ticked | K7, K8, K11 | `main` |
| 9 | `fix/spike-private-fields` | The spike's saved answers also drop `promoted_by_*` and `uploaded_by_email` | | `main` |
| 10 | `feat/kb-upload` | Knowledge-base upload script | A5, C2 | `main` |
| 11 | `feat/decisions` | Decision agent, stops and step-ups, metrics, in OFF mode | C1–C3, R2, R3, §8 | `feat/kb-upload` |
| 12 | `feat/meko-on` | ON signal store, traces and allow ledger, hygiene audit, `--meko dry`, quota guard | A5–A7, C3–C5, R5, R7, R8 | `feat/decisions` |
| 13 | `docs/m2-results` | ON vs OFF table for seed 42 from the first live run | §8 | `feat/meko-on` |
| 14+ | M3 onward | Analyst agent, approvals and learnings; then M4–M6 per the plan | | |
