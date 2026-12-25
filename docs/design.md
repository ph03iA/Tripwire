# Tripwire technical design

What to build and why is in the [PRD](prd.md); when, in the [build plan](plan.md). This file covers how.

## Repo layout

Two npm workspaces. Everything except the UI lives in one engine package, so no shared-types package is needed: the dashboard imports types from the engine.

```
context-con/
  package.json              workspaces: packages/*
  AGENTS.md, CLAUDE.md      instructions for coding agents
  packages/
    engine/src/
      types.ts              events, labels, account profiles (signals, decisions and patterns come next)
      generator/            seeded stream: rng, world, scenarios, decoys, background, generate, index (CLI)
      meko/                 mcp.ts (memory, knowledge base, conversations, artifacts), rest.ts (datapacks, uploads, promotion)
      db/                   Postgres store on PGlite, filled as the runner replays (AMP was on the Free plan, but OFF mode must make no Meko calls: K5)
      agents/               login.ts, device.ts, txn.ts, support.ts, decision.ts
      learning/             indicators.ts, recall.ts, analyst.ts (M3)
      run.ts                world simulator: replays events, applies outcomes, --meko on|off, writes runs/<id>.json
      metrics.ts            scores a run against the labels
      server/               Hono for the dashboard: serves the run records; approve/reject patterns; holds the API key
    dashboard/              React + Vite: homepage, live feed, account timeline, decision anatomy; patterns, metrics, replay (M5)
  knowledge/                fraud playbooks, risk rules, step-up policy (.md) → `patterns` knowledge base
  data/                     events.jsonl, labels.json, accounts.json (seed 42 committed)
  runs/                     recorded runs, so replay and metrics cost no Meko quota (git-ignored)
  recorded/                 the committed run records the static demo (U7) and the README's results come from
  docs/                     prd.md, plan.md, design.md, meko-api.md, walkthroughs
```

## Who does what

With `--agents rules`, nothing on this list calls a model, and every decision is deterministic. With `--agents llm` (M2.5, see the PRD's decision), each detection agent's model also reviews its events and adds signals on top of its rules, and the decision agent's model decides within guardrails; see [AI agents](#ai-agents-m25) below.

| Component | How it decides | Meko calls (ON mode) |
| --- | --- | --- |
| Login / Device / Txn / Support agents | Rules over their own events, plus Postgres counts and the account profiles. The device agent also sees every event that has client fields, alongside its owning agent. When their score is ≥ 0.2 they recall shared signals. A recalled signal counts only on an entity match inside the 72-hour window. They also recall approved patterns, by browser (the device agent, at a login on a rare string), by payee (the txn agent, at a new payee) or by sequence (the event's own agent, at its last step), and one counts only if it matches what's visible at the event (A6). | `memory_add` a **risk signal** when score ≥ 0.4. `memory_search` by account, device, IP or payee, scoped to the run with `run_id` (K2); `knowledgebase_search` on `patterns` for approved patterns (K3). Every search is recorded. |
| Decision agent | Runs on every sensitive event and on any signal ≥ 0.7. Risk = noisy-OR of the strongest signal per type in the last 72h: ≥ 0.8 BLOCK, 0.5–0.8 STEP-UP, else ALLOW. Writes the "why" from the decision record, quoting the matching fraud playbook and the step-up policy. STEP-UPs and BLOCKs get their own trace turn; every ALLOW goes into the daily allow ledger. | `memory_search` (signals) and `knowledgebase_search` (playbook and policy passages, patterns), each with the case `conversation_id`; `conversation_create` / `conversation_add_message` with a fact-free user turn, the decision record as output, `reasoning` and `plan` |
| Analyst agent | When a case closes, picks the indicators that define a pattern from those code measured on the case (the browser string and its rarity, failed logins that share it across accounts, a new device, payees, the order of events), and writes an incident report. | Candidate pattern and incident report → `artifact_put` (no memory until approved; the case keeps its list of version hashes). Approved by evidence (a failed code or a reported loss) or by a person (L3) → approval conversation in `patterns`, `memory_add` linked to it, `memory_promote`, then confirm in the promoted list (K4). Reject → the draft is marked rejected. A pattern approved by evidence starts on probation, and the codes at the events it matches prove it or retire it (L6). |

### AI agents (M2.5)

- **Batches.** Each detection agent queues the events it handles. A batch is reviewed when it holds 50 events, or at once when the event just added can't wait: it gets a decision with evidence on an account, device, IP address or payee the batch already holds, or it trips the pattern alarm (a successful login or sensitive event whose browser, IP address or device is shared by at least 5 accounts with at least 5 failed logins in the last hour). That's about 170 batch reviews per seed-42 run; reviewing on every reading would be 726. A review closed by a decision reuses that decision's memory search, so reviews make no Meko searches of their own. (A live AI run still made 351 memory searches against the rules' 311: it writes more signals, and more of them aren't indexed yet when an event searches.)
- **What a review sees:** the batch, each event's rule readings marked shared or not, the pattern readings over the agent's last hour, and the signals the closing decision recalled. It answers in strict JSON. Event IDs and types are limited to the batch's and the agent's own.
- **The floor.** A proposal is shared only when it scores 0.4 or more and beats every signal already on its event with its type. Rule signals are never changed. A `shared_device` also needs the rule `device.shared`'s reading on its event, since whether other accounts used a device is measured, not judged: in four AI run records the models claimed it 107 times, always on a legit event and never on a device another account had used.
- **Decisions.** The decision agent's model gets the event, the account, the signals the decision may see, the step-up policy and the five playbooks. Code says what's new to the account, so the model doesn't guess: a device is in the profile, new, or first used so many hours or days ago, and a payee is new when the app says so. Its answer is checked, then capped (`capAction`, shared with the rules): no BLOCK on a device in the account's profile, without the rules' own signals at 0.8, on signals that only an IP address links to the event, or on signals from before the device's last passed code, and no STEP-UP that leans on weak model signals. A STEP-UP on rule signals is the model's own judgment, and stands. Below the caps is a floor: an ALLOW where the rules alone would block becomes a STEP-UP (`policy.block-floor`). The prompt leaves out the browser string, which an attacker writes; the detection and analyst prompts quote it (`clientText`). `need_more` runs one entity search, which in OFF mode reads only the owner agent's signals. The record keeps `decidedBy`, the rules' own answer, the guardrails, the search and the tokens, and the trace turn names the model.
- **Models and hand-over.** `DETECTION_MODELS` and `DECISION_MODELS` in `llm/models.ts`. A bad answer is asked once more. A lasting failure (a 429 the client couldn't wait out, a refused key or request) takes a model out for the run; a passing one (a 5xx, a timeout) hands over that call only.

Datapacks:
- `signals`: signals, case conversations and the allow ledger. Cleared at the start of every ON run. Each run writes its rule signals under its own run conversation and recalls them with `run_id`, so runs never mix (K2). Model signals go under the run's AI-signals conversation, which recall doesn't search.
- `patterns`: playbooks, rules, policy, and approved patterns, which are its only memories. A promoted pattern can't be deleted through the API (K7), so each evaluation run gets a fresh `patterns` datapack.

The brief asks for these two to stay separate. With a fresh `patterns` datapack for each evaluation run, they use all 10 of the Free plan's datapacks (the Standard tier allows 50): see the [budget](spikes.md#datapacks-budget).

### Meko ON vs OFF

- **ON:** agents share signals through `signals`, recall approved patterns from `patterns`, and the decision agent quotes the knowledge base.
- **OFF:** no Meko calls at all. Each agent keeps its own signals in process. A decision sees only the signals of the agent that owns the event (support owns account changes, transactions own payments, and so on). No knowledge base, no learnings.
- **Both:** same rules, thresholds, Postgres counts, profiles and policy.
- **What OFF still has:** the device agent's own view of which accounts share a device, because device history is its own data. OFF loses the other agents' signals and the learned patterns. An ON run without learning (`--learning off`) separates those two effects.

### Runner rules

- **World simulator:** the replay may read the labels, but only to simulate the world: who holds the phone when an OTP is sent, and which payments are reported lost. Agents and the learning loop never see labels, scenario IDs or steps; they see only events, profiles and the `step_up_result` events the runner writes.
- **No future data:** each event is inserted into Postgres when it is replayed, so no query can see a later event.
- **Stops are final for the attacker:** after a BLOCK or a failed STEP-UP, later events from the device that triggered it are denied on every account. A BLOCK gets no answer back, so its device gets one recovery code when it comes back to that account: a pass unlocks it and marks the BLOCK a mistake, and a failure confirms it. Payments and credential changes from devices not in the account's profile and not verified by a passed step-up get a STEP-UP first: the owner passes and the device is verified, while an attacker fails, which is another stop. A denied event is never scored or stored.
- **Prevention is measured, not assumed:** a chain counts as prevented only if the runner actually denied its takeover event.

## Data

Three files per seed, written by `npm run generate`:

| File | Who reads it |
| --- | --- |
| `events.jsonl` | Agents, one event at a time through the runner |
| `accounts.json` | Agents: what the app knows about each customer before the stream starts |
| `labels.json` | The runner (OTP outcomes and reported losses only) and `metrics.ts`. Never the agents or the learning loop. |

```ts
// Full definitions: packages/engine/src/types.ts
type Base = { id: string; ts: string; accountId: string };           // "evt_000123", ISO-8601 UTC, "acc_0042"
type Client = { ip: string; geo: { country: string; city: string }; deviceId: string; userAgent: string };  // a live event's geo may add lat and lon

type TripwireEvent = Base & (
  | Client & { kind: "login"; success: boolean; method: "password" | "otp"; failureReason?: "bad_password" | "locked" }
  | Client & { kind: "password_reset"; channel: "email" | "sms" | "support" }
  | Client & { kind: "account_change"; field: "email" | "phone" | "password" | "payout_method" | "2fa_off"; channel: "web" | "app" | "support" }
  | { kind: "support_contact"; channel: "phone" | "chat"; intent: "reset_password" | "change_email" | "other";
      callerPhone: string; callerGeo: { country: string; city: string };          // phone calls have no client fields
      verification: { method: "kba" | "otp" | "none"; passed: boolean } }
  | Client & { kind: "transaction"; type: "card_charge" | "transfer" | "payout"; amountMinor: number; currency: "INR";
      merchantId?: string; merchantCategory?: string; payeeId?: string; payeeIsNew?: boolean; status: "approved" | "declined" }
  | { kind: "step_up_result"; passed: boolean }   // written by the runner when a STEP-UP is answered
);

type AccountProfile = {
  id: string; registeredPhone: string; home: { country: string; city: string };
  knownDevices: { id: string; userAgent: string }[]; knownPayees: string[]; bankPayee: string;
};

type Label = {
  eventId: string;
  scenario: "normal" | "s1_cred_stuffing" | "s2_support_reset" | "s3_card_testing" | "s4_fraud_ring" | "s5_repeat_attacker" | "s6_traveler";
  attack: boolean;
  chainId?: string;           // "s1", "s2", "s3", "s4-1"…"s4-5", "s5"
  role?: "victim" | "probe";  // probe = attacker traffic against an account that isn't the chain's victim
  step?: number;              // phase, 1-based; several events can share one
  takeoverStep?: boolean;     // the event where money leaves
};
```

```ts
// Built in packages/engine/src/types.ts.
type RiskSignal = {
  agent: "login" | "device" | "txn" | "support";
  ruleId: string;         // "device.shared": which rule fired
  accountId: string; eventId: string; ts: string;
  eventKind: "login" | "password_reset" | "account_change" | "support_contact" | "transaction"; // what the signal is about
  type:
    | "credential_stuffing" | "failures_then_success" | "impossible_travel" | "login_after_support_reset" // login
    | "new_device" | "shared_device" | "rare_user_agent" | "new_device_after_reset" | "pattern_match"   // device
    | "card_testing" | "high_value_new_payee" | "payout_new_bank" | "amount_anomaly"                    // txn
    | "weak_verification" | "caller_mismatch" | "sensitive_change";                                    // support
  score: number;          // 0..1
  entities: { ip?: string; deviceId?: string; merchantId?: string; payeeId?: string };
  evidence: string;       // one sentence; a pattern_match names the pattern's case and memory
  memoryId?: string;      // its Meko memory, in ON mode
};
// Sent to memory_add as one line naming every entity, so keyword search finds it by any of them:
// "[signal][device] acc_0042 shared_device 0.8 device dev_9f3a ip 49.36.1.7: device used by 3 other accounts in 7 days (evt_000913/device.shared, 2026-11-03T10:22:00.000Z)"

// Built in packages/engine/src/signals/meko.ts and runner/replay.ts.
type Retrieval = {
  eventId: string; agent: string;                   // the Meko agent ID that searched
  tool: "memory_search" | "knowledgebase_search"; datapack: string;
  conversationId: string;                           // the account's case, so the portal shows it in that trace (K11)
  query: string; returnedIds: string[]; usedIds: string[]; // a pattern search: the patterns returned, and the one that matched
  timedOut?: string[];                              // fresh signals the search still missed after repeats (A7)
};

type Decision = {
  eventId: string; accountId: string; ts: string; trigger: "sensitive" | "signal";
  action: "ALLOW" | "STEP_UP" | "BLOCK";
  risk: number;           // 0..1: the noisy-OR, or in llm mode the model's own estimate
  capped: boolean;        // the action was lowered by a cap, named in rulesApplied (policy.ai-cap, policy.boost-cap, policy.probation-cap, policy.ip-cap, policy.answered-cap, policy.known-device-cap, policy.ai-weak-cap); a raised one (policy.block-floor) isn't capped
  signalsUsed: string[];  // "<eventId>/<ruleId>" of the strongest signal of each type, or in llm mode those the model cited
  rulesApplied: string[]; // those signals' rules, then the policy rule
  quotes: { documentId: string; text: string }[];  // playbook + step-up policy passages, on a STEP-UP or BLOCK (ON only)
  retrievals: Retrieval[];                          // every Meko search made for this event
  reasoning: string;      // the plain-English "why", also sent to Meko: a template over the fields above, or in llm mode the model's own
  conversationId?: string;
  outcome: "allowed" | "watched" | "passed" | "failed" | "blocked" | "unanswered";  // watched: not acted on, on a failed login or in a softer mode (P4); unanswered: only live, when a code expires
  recovery?: { eventId: string; passed: boolean }; // a BLOCK's, once its device came back and answered its recovery code
  latencyMs: number;
  // llm mode only
  decidedBy?: string;                                // the model, or "rules" when none decided
  rules?: { action: Action; risk: number };          // what the rules alone would have done
  guardrails?: string[];                             // every cap, floor or fallback that shaped the decision
  needMore?: { entity: string; found: number };      // the one extra search the model asked for
  modelCalls?: number; tokens?: TokenUsage;
};

type Review = {            // llm mode: one batch a detection agent's model reviewed
  agent: AgentName; reason: "decision" | "alarm" | "size" | "end"; closedBy: string; events: number; promptChars: number;
  model?: string; calls: number; tokens?: TokenUsage;
  proposed: number; added: number;                   // signals it proposed, and those shared on top of the rules'
  fallback?: string;                                 // why the rules' signals stood alone
};
```

## Planted scenarios

At most 2,000 events from 150 accounts over 14 days. Each planted story gets its own accounts, and background traffic is trimmed to fit. The expected outcomes are hypotheses, confirmed or corrected while tuning on seed 42 (M2–M3).

| Chain | Phases | Expected with Meko ON | Expected with Meko OFF |
| --- | --- | --- | --- |
| s1 | **1:** 2–3 failed logins on each of 15 probe accounts and 2 on the victim, ~40 s apart, overnight, from residential IPs in Indian cities, all with one rare Linux browser string. **2:** success on a new device. **3:** email change. **4:** payout of ₹80–99k to a new bank account (the mule). | Stopped at phase 3: the login and device signals reach the email-change decision (1 step early) | The payout is stopped at best, by the transaction agent alone (0 early) |
| s2 | **1:** a support call passes KBA from a phone that isn't on file. **2:** password reset via support. **3:** new-device login. **4:** ₹1,80,000 to a new payee. | Stopped at phase 2: the support agent's signals reach the reset decision, and the OTP goes to the real owner, so the caller fails (2 early) | Stopped at the phase-3 login at best (1 early): the login agent's own `login.after-support-reset` (0.7) triggers a review, and its step-up fails. So the comparison is ON at the reset vs OFF at the login. |
| s3 | **1:** six ₹1–₹10 charges at different merchants, some declined. **2:** a ₹45,000 electronics purchase. | Purchase stopped (0 early) | Same: the transaction agent sees it alone |
| s4-1…s4-5 | **1:** login from one shared device. **2:** ₹8–15k to the same new payee. The five accounts are about 10 h apart. | s4-2…s4-5 stopped at the transfer, because the device agent's shared-device signal reaches the decision (0 early). s4-1 is missed. | Missed: each transfer looks normal to the transaction agent |
| s5 | s1's attacker, 7 days later, on 12 probe accounts and a new victim. Same browser string, cadence and mule account; new IPs and devices. | Stopped at phase 2. The approved s1 pattern matches what is visible at the login: the browser string, the cadence, the spray running at the same time (2 early). The pattern is on probation, so the login gets a code, and the attacker fails it. | Same as s1 |
| s6 (not a chain) | Seen at home on their usual phone, then 2 h later in Bangkok on the same phone, with normal spending | Impossible-travel fires. At 0.7 it's a STEP-UP, which they pass, then ALLOW. | Same |

"Prevented" means the runner denied the takeover event. "Steps early" counts phases, not events: the takeover phase minus the phase where the chain was stopped.

**Visible when:** the mule account only appears at s1/s5's payout, so the s5 pattern match at the login must rely on the browser string, the cadence and the concurrent spray.

### Decoys

Benign customers who each share one suspicious trait with an attack. They exist so that no single field value gives an attack away. A test checks, for every seed, that each value seen in an attack also appears in benign traffic.

| Decoy | Looks like |
| --- | --- |
| 3 customers who already own a Linux desktop with the rare browser string; one mistypes twice before logging in | s1/s5's browser string |
| 1 customer with a new laptop using that browser string: 2 failed logins, then success, in daytime with no spray | s1/s5's login, minus the context |
| 3 customers who add a new bank account and pay out to it, one for ₹80–99k | s1/s5's payout |
| 2 password resets via support after a KBA check, one from another phone in another city; both then log in on a known device | s2's first two phases |
| An email change via support chat after KBA, an email change on the web, and a general KBA call | s1's phase 3, s2's support call |
| ₹1.2–2L to a new payee, ₹60k–1.5L to a known payee, two purchases of ₹25–70k, an ₹80–99k payout to their own bank | s2's transfer, s3's purchase, s1's payout amount |
| One customer adding a card to three apps (three ₹1–₹2 checks in minutes), plus three single ₹1–₹10 checks | s3's probing charges |

Background traffic also mixes in runs of 2–3 failed logins, KBA support calls, switches to a new bank account, and tiny and large payments.

## Week-1 checks

The unknowns (K1–K11) and how each is tested are in the [build plan](plan.md#week-1-checks). The answers, measured against Meko on 2026-11-23 to 26, are in [spikes](spikes.md). One shapes the trace walkthroughs (K11): a case's searches show in the Observe view of the datapack each ran in, under the case's ID. So a walkthrough shows the case in `signals` and its pattern searches in `patterns`.
