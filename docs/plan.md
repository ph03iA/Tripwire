# Tripwire: Build Plan

| | |
| --- | --- |
| Status | v2, 2026-11-23 (reworked after the first review) |
| Internal target | Submit by **Jan 15, 2027** |
| Hard deadline | Jan 17, 2027, 9:30 AM PT (11:00 PM IST) |
| Related | [PRD](prd.md) · [Technical design](design.md) · [Meko API notes](meko-api.md) |

Requirement IDs (D1, A1, C1, …) refer to the [PRD](prd.md). In the tables, **You** marks steps only you can do (accounts, sign-ups, personal details); everything else is build work.

**What changed in v2:**
- The riskiest pieces now come first. M2 is a thin live slice (s2 stopped in Meko with its full trace), and M3 proves the s1→s5 learning path. Both land before any dashboard work.
- Full evaluation moves to January, after the monthly Meko quota resets, and away from the holiday weeks.
- The quota guard is a Must from M2.

## Milestones

| Milestone | Dates | Exit criteria |
| --- | --- | --- |
| [M0 Foundations](#m0-foundations-nov-2229) | Nov 22–29 | Generator v2 done; both datapacks exist; K1–K11 answered in `docs/spikes.md` |
| [M1 Data and agents, OFF mode](#m1-data-and-agents-off-mode-nov-30dec-6) | Nov 30–Dec 6 | An OFF run on seed 42 writes signals and a run file; a test proves no query sees an event before it's replayed |
| [M2 Thin live slice](#m2-thin-live-slice-dec-713) | Dec 7–13 | In a live ON run, s2 is stopped at the reset and its trace, with every search, is in the Meko portal. A stopped chain's payment is denied. The hygiene audit passes. ON vs OFF table for seed 42. |
| [M2.5 AI agents](#m25-ai-agents-nov-28dec-13) | Nov 28–Dec 13 | Detection and decision agents run on free-tier models on top of the rules, within guardrails. AI vs rules on seed 42, with Meko off and on. |
| [M3 Memory pays off](#m3-memory-pays-off-dec-1420) | Dec 14–20 | In ON with the rules alone, s5 is stopped at its login by a decision citing the s1 pattern, confirmed in the promoted list (a BLOCK until 2026-12-25; since then a failed code, because the pattern is on probation); without learning, at the email change. With the AI agents it's stopped at its login either way, and with learning that decision uses the pattern. No rare-browser decoy is blocked. Met live on 2026-12-25, with the rules and with the AI agents. |
| [M4 Dashboard I](#m4-dashboard-i-dec-2127) | Dec 21–27 | A recorded run can be played back in the browser, and every decision taken apart |
| [M5 Dashboard II](#m5-dashboard-ii-dec-28jan-3) | Dec 28–Jan 3 | The metrics page shows the seed-42 ON and OFF runs |
| [M6 Evaluation and docs](#m6-evaluation-and-docs-jan-410) | Jan 4–10 | Results table filled from held-out seeds. A clean clone runs the OFF demo in under 5 minutes. A fast run finishes in under 10 minutes. The clean clone is met (about 20 s); the results and the live learning run's time come from the live batch. |
| [M7 Ship](#m7-ship-jan-1117) | Jan 11–17 | Submitted on HackerEarth |

### M0 Foundations (Nov 22–29)

| Task | Who | Req |
| --- | --- | --- |
| ✅ Event schema and seeded generator | | D1–D3 |
| ✅ Generator v2: low-and-slow s1/s5, decoys, account profiles, chain labels, traveler fixture, size cap | | D3.1–D3.4, D6 |
| ✅ Register on HackerEarth (name, email, company, LinkedIn, GitHub) | You | Submission |
| ✅ Sign up for Meko Cloud (Free), create an API key under **Settings > API Keys**, put it in `.env` as `MEKO_API_KEY=` | You | K9 |
| ✅ Create an empty public GitHub repo; then the existing history gets pushed to it | You | Submission |
| Ask on the Meko Discord when the monthly quota resets. Hackathon credits are answered (the free Standard tier, 2026-12-05), and so is AMP (K5). | You | K8 |
| ✅ Meko client in `packages/engine/src/meko/`: MCP (memory, knowledge base, conversations) and REST (datapacks, uploads, artifacts, promotion) | | K9 |
| ✅ Create the working datapacks, `tripwire-signals` and `tripwire-patterns` (created 2026-11-24; [budget](spikes.md#datapacks-budget)) | | §7 |
| ✅ Spike script that answers K1–K11; results written to [`docs/spikes.md`](spikes.md). Only the reset date (K8) is still open. | | K1–K11 |
| ✅ Update `design.md` with the answers | | |

### M1 Data and agents, OFF mode (Nov 30–Dec 6)

| Task | Req |
| --- | --- |
| ✅ Postgres store (PGlite, K5): events table, device↔account and payee↔account views. The runner inserts each event as it replays. | D4 |
| ✅ Knowledge docs in `knowledge/`: fraud playbooks (one per attack type), `risk-rules.md`, `step-up-policy.md` | A5, C2 |
| ✅ Upload script for the knowledge docs into `tripwire-patterns` (`npm run upload-knowledge`) | A5, C2 |
| ✅ Runner: fast mode, `--meko off`, run record. The quota guard moved to M2, with the ON runner (spec §6). | R1, R4, R6 |
| ✅ All four detection agents in OFF mode, reading the account profiles, with tests | A1–A5, D6 |

Exit check: `npm run replay -- --seed 42 --meko off` writes signals and a `runs/<id>.json` file. A test shows that an agent query can't see an event that hasn't been replayed yet.

### M2 Thin live slice (Dec 7–13)

| Task | Req |
| --- | --- |
| ✅ ON mode: signals written with `memory_add` and recalled with `memory_search`, filtered by entity and the 72-hour window. The runner waits until a new signal is retrievable; run reset. | A5–A7, R5 |
| ✅ Decision agent: triggers, noisy-OR risk, policy, quoted playbook and policy passages, decision record with every retrieval | C1–C3 |
| ✅ Stops and step-ups: attacker locked out after a stop; OTP outcomes from the world simulator | R2, R3 |
| ✅ Traces: one Meko conversation per case, a turn per flagged decision, searches carrying the case `conversation_id`; daily allow ledger | C4, C5 |
| ✅ Memory hygiene: fact-free user turns, ID-based trust, end-of-run audit | R8 |
| ✅ `metrics.ts`: prevented and caught-early per chain, from what the runner executed | §8 |
| ✅ Dry run first: `--meko dry` reports the conversation calls and searches a run needs, checked against the ceiling | R7, §9 |
| ✅ Two live ON runs on seed 42, both on 2026-11-26, with the same results ([results](results.md)) | |

### M2.5 AI agents (Nov 28–Dec 13)

| Task | Req |
| --- | --- |
| ✅ One fetch client for Gemini and Groq with strict JSON answers, pacing, hand-over and a daily quota guard; `npm run llm-check` (#15) | G6 |
| ✅ Detection agents review every event in batches on top of the rules floor, with pattern readings and the pattern alarm (#16, #18) | A1–A7 |
| ✅ The decision agent's model decides within guardrails, with `need_more` and the rules as fallback (#17) | C1–C3 |
| ✅ After a stop, an unverified device gets a code instead of a refusal (#19) | R2 |
| ✅ Weak model signals can't ask for a code; a passing model failure keeps the model (#20) | C2 |
| ✅ AI runs of seed 42: two with Meko off, one live with Meko on ([results](results.md)) | §8 |
| ✅ Re-measure #20 on a live run: 2026-12-05, with #22–#24 ([results](results.md)) | §8 |

### M3 Memory pays off (Dec 14–20)

| Task | Req |
| --- | --- |
| ✅ Memory search with the AI agents: model signals go under their own conversation, which recall doesn't search, and the search limit goes from 20 to 50 ([spike](spikes.md#other-things-learned)). Recall 0.17 → 0.76 on a live AI run, attack results unchanged ([results](results.md)) | A5 |
| ✅ Pattern reset: a fresh patterns datapack per learning run, with a probe search before it; `--learning off` for the comparison ([live check](spikes.md#other-things-learned), 2026-12-05) | R5 |
| ✅ Analyst agent: case closes → indicators → candidate pattern and incident report, both saved as artifacts, with a version-hash list per case. A dry learning run of seed 42 closes 9 cases, s1 and s5 at the email change on the rare browser and the spray ([artifacts check](spikes.md#other-things-learned), 2026-12-05) | L1, L2 |
| ✅ Approval: a simulated analyst reviews each draft a simulated day after its case closes, and `npm run approve` lets a person review a draft a run left. On approval: approval conversation, `memory_add` linked to it, promote, confirm in the promoted list. A dry learning run of seed 42 approves and promotes s1, s2, s3, s4-1, s4-2 and s5, rejects 2 look-alikes, and leaves 1 for a person. The HTTP endpoint moves to M4. | L3, L4 |
| ✅ Agents recall approved patterns at successful logins with a rare browser string, and add `pattern_match` signals on the indicators visible there. In a dry learning run of seed 42, the rules stop s5 at its login (phase 2) with s1's pattern, against the email change without learning. The 6 customers' rare-browser logins that get the pattern back don't match it. | A6 |
| ✅ Learning runs of seed 42, dry: s5 is stopped at its login with learning and at the email change without, and no decoy matches. One live run without learning (2026-12-05). The live learning runs and any tuning they call for move to M6, after the app is built ([results](results.md)). | §8 |

### M4 Dashboard I (Dec 21–27)

Holiday week, so the scope stays small.

| Task | Req |
| --- | --- |
| ✅ `packages/dashboard` (React + Vite, no UI kit); a Hono server in the engine package that serves the run records. No SSE: playback reads the record | U1–U3 |
| ✅ Approval endpoint on the server, moved from M3. The queue that calls it is M5's | L3 |
| ✅ Paced replay, as playback of a recorded run in the dashboard rather than a CLI mode | R1 |
| ✅ Homepage: the run as an ASCII field, its numbers, how Tripwire decides, the attacks, the repeat attacker | U10 |
| ✅ Live feed with risk colors and text labels | U1 |
| ✅ Account timeline | U2 |
| ✅ Alert view: decision, why, signals by agent, how the risk adds up, patterns, rules with the playbook quote, link to the Meko trace | U3 |

### M5 Dashboard II (Dec 28–Jan 3)

Holiday week again, and the end of December's quota, so no live evaluation runs.

| Task | Req |
| --- | --- |
| ✅ Approval queue and patterns library, with reuse counts: the drafts waiting for a person, who reviews them in the dashboard (a live learning run's only, the server's rule), each approved pattern with the searches that returned it and the logins it matched, and the rejected drafts | U4, L3 |
| ✅ Metrics page: ON vs OFF on the same seed and agents, with PRD §8's measures, every chain's phases on both runs, and what Meko did. On seed 42: 8 of 9 chains stopped with Meko, 4 of 9 without | U5 |
| ✅ Replay from recorded runs: the live feed's chapters, each chain's stop or takeover and the approval of a pattern a later login matched, move the playhead there. The feed links the same stream on the other side of Meko. The run picker switches between recorded runs | U6 |

### Self-learning (approved 2026-12-11, before the live batch)

Tripwire learns by itself, only from outcomes it can see. Each part is its own PR, with before-and-after counts on seeds 42 and 101–105 ([results](results.md)).

| Task | Req |
| --- | --- |
| ✅ Approval by evidence: a failed code or a reported loss approves a case's pattern, on probation, and later codes prove it or retire it. The stand-in that approved drafts from the labels is gone (2026-12-25) | L3, L6 |
| ✅ Recovery codes: a blocked device back on the same account gets a code, so a wrong block is undone and a right one is confirmed. A passed code also answers for the signals before it, so they can't block the owner again | R2, C2, L3 |
| ✅ Learning from misses: patterns also come back by payee and by sequence, and a reported loss boosts the rules that saw it until a customer passes a code the boost asked for. On these streams it costs one customer's code per loss and catches nothing more | A6, L6, L7 |
| Meko's Self-learning measures and fixes the playbook searches, if a small live check (K12, asked first) passes | U9 |

### M6 Evaluation and docs (Jan 4–10)

| Task | Req |
| --- | --- |
| ✅ M3's live learning run of seed 42 with the rules (2026-12-25). It met M3's exit criterion. It also blocked a look-alike on a device in the account's profile, so the known-device cap followed, checked on seed 42 OFF and dry before the held-out runs ([results](results.md)) | §8 |
| ✅ Then, on frozen code: seeds 101–105, one OFF and one live learning run each with the rules (2026-12-25). Not run: a stability re-run of one seed from the same starting state, about 290 memory searches. Dry runs put the batch at 1,672 memory searches and 609 knowledge-base searches (2026-12-25, after self-learning Part 3; 1,653 memory searches on 2026-12-06) | D5, R5 |
| ✅ The AI agents on seed 42, with Meko off, then live with learning (2026-12-25). Dropped for quota on 2026-12-06, and back since the Usage page showed that the quota resets ([results](results.md)). Reading the two runs turned up three wrong facts in the decision model's prompt, [fixed the same day](results.md#what-the-decision-model-was-told-wrong) (#56). Not run live since | §8 |
| Dropped for quota (2026-12-06): the "ON without learnings" run (a Could) | §8 |
| ✅ Results table and method in the README: `npm run results` renders the tables from `recorded/`, and a test keeps the README in sync (#40). The method, the architecture and how Meko is used are in the README | DOC1, DOC3 |
| ✅ [`docs/walkthroughs.md`](walkthroughs.md), from seed 42's live learning run: s2 stopped at the reset, s5 pattern reuse, s6 STEP-UP then ALLOW, a routine ALLOW from the ledger, and one the run got wrong | DOC2 |
| ✅ UI polish and an accessibility pass: every page at 1440, 720, 390 and 320 px, keyboard only and with motion paused (#41) | §9 |
| ✅ Setup tested from a clean clone, with an empty npm cache: about 20 s to the dashboard, with the OFF replay at 4.5 s. MIT licence | §9, Submission |
| ✅ Static demo on GitHub Pages: the dashboard over the run records in `recorded/`, with no server and no keys (#39) | U7 |
| What each rule did over the live runs, in SQL: built and tested on 2027-01-02. Left: create the signals datapack's Postgres, file the five held-out live runs there, and compare its answer with [the one in the results](results.md#which-rules-ask-for-the-codes). The owner said yes that day, but [Meko had databases off](spikes.md#databases-were-off-on-2027-01-02) | R9 |
| If time allows: case notes, self-learning panel, Ollama explanations | L5, U8, U9 |

### M7 Ship (Jan 11–17)

| Task | Who | Req |
| --- | --- | --- |
| Write the video script, record, edit (under 5 minutes) | You + me | DOC4 |
| Final checks: links, setup steps, licence, demo link | | Submission |
| Submit on HackerEarth by Jan 15 | You | Submission |
| Optional: share the demo link for People's choice votes | You | |

## Week-1 checks

Every check runs from one spike script against the real Meko account (`npm run spike -- k1 …`). The answers, from 2026-11-23, are in [spikes](spikes.md).

| ID | Question | How to check | If it fails |
| --- | --- | --- | --- |
| K1 | Is a signal retrieved, by its expected ID, when another agent handles a linked event on another account, and how fast? | Agent A writes a signal about device D on account 1. Agent B searches while handling account 2 on device D. Poll until the expected ID comes back or 30 s pass. | Pace the replay to the measured delay; record timeouts |
| K2 | Can we start each run clean? | Write test signals under 4 agent IDs, call `memory_delete_all` per agent, search again. Also try a `run_id` filter on search. | Clear the datapack by hand between runs |
| K3 | Which search returns promoted patterns best? | Add and promote a test pattern, then query it with `knowledgebase_search` and with `memory_search` | Use whichever finds it; `patterns` holds only approved patterns either way |
| K4 | What does promotion need, and how do we confirm it? | Create a conversation in `patterns`, `memory_add` linked to it, promote at once and again later, then promote the same ID twice. Check the promoted list each time. | Bounded retries; confirm via the promoted list; treat a repeat as done |
| K5 | Is AMP Postgres available on the Free plan? | Ask the agent to create one; check the endpoint and the budget | PGlite locally, same SQL |
| K6 | What does Meko extract from a trace turn, under which agent ID, and how long does it take? | Save a turn whose user turn is fact-free, with the details in output and reasoning. List every memory page over a few minutes. | The audit deletes anything not written by the runner (R8) |
| K7 | Can promoted patterns be deleted between evaluation runs? | Try `memory_delete_by_id` on a promoted memory, then try in the portal | A fresh `patterns` datapack per evaluation run (up to 6) |
| K8 | How fast do runs use up the quota, and when does it reset? | Count calls during K1–K7; ask on Discord | Develop in OFF mode; evaluate after the reset; ask for credits |
| K9 | Does Node connect with our headers? | Connect with the MCP SDK and list tools; send one REST call | Use REST wherever an endpoint exists |
| K10 | How large can one conversation message be? | Save a ledger turn of about 150 lines | Split the ledger by half-day |
| K11 | Do searches tagged with a `conversation_id` show up in that conversation's trace, including searches in `patterns`? | Run one search in each datapack with a case's `conversation_id`, then open the trace in the portal | The decision record lists every search either way |

## Meko quota budget

| Resource | Limit (Standard) | Per ON run | Notes |
| --- | --- | --- | --- |
| Conversation calls | 10,000 / month | 120 ceiling | STEP-UP and BLOCK traces, case files, allow ledger (14), approvals. Measured by the M2 dry run before the first ON run. |
| Searches | 5,000 memory searches and 5,000 KB searches / month (Free: 1,000 each, K8) | ≤ 800 in all | Memory searches: agent recall, plus a signal check on each decision trigger (275 on seed 42). KB searches: patterns and playbook passages. `context_search` isn't counted, but Tripwire doesn't use it. The M2 dry run measures each kind. |
| Datapacks | 50 (Free: 10 ever) | 2 working, 6 for evaluation | Deleting one doesn't free its slot. 4 are used (the default one, `tripwire-spike` and the 2 working ones), and promoted patterns can't be deleted through the API (K7), so this makes 10; see the [budget](spikes.md#datapacks-budget) |
| Knowledge storage | 5 GB | < 1 MB | A handful of markdown files |

All development runs use OFF mode, which makes no Meko calls. ON runs are kept for integration checks and evaluation:

| When | ON runs | Conversation calls (ceiling) |
| --- | --- | --- |
| December | M2: 2, M3: 4 | 720 |
| M6, when the owner says | Seed 42 with learning: 1; seeds 101–105: 5; a re-run: 1 if the quota allows | 840 (about 300 expected) |

Searches set the real limit. Measured ON runs use about 310 memory searches with the rules and 350 with the AI agents. The Free plan's 1,000 a month ran out on 2026-12-02, and on 2026-12-05 the owner took Meko's free Standard tier for ContextCon teams, until Jan 31, 2027. On 2026-12-06, with 2,312 memory searches used, we planned on no new quota: M6's live runs would use the rules (about 300 each), without the AI agents' live learning run and the ablation. On 2026-12-11 the Usage page said the counts are per calendar month and reset on January 1 (UTC), so the AI agents' run came back into the batch. Dry runs on 2026-12-06 put the batch at 1,653 memory searches: 273 for seed 42 with learning, and 267, 285, 284, 268 and 276 for seeds 101–105. Seed 42's live run used 7% more than its dry count (292 against 273), so expect about 1,770, leaving about 920. The batch ran on 2026-12-25 and took 2,197 memory searches and 652 knowledge-base searches: seven live runs that finished, the AI agents' among them, and two that failed. That makes 4,509 memory searches ever, 3,202 of them in December.

**The search caps, not conversations, decide how many ON runs fit.** The quota guard counts every call it has ever logged, while Meko counts per calendar month. So it refuses runs that would fit, which is the safe side.

The quota guard refuses a run that would go over. If the quota still runs short, drop the re-run first, then record the video from recorded runs.

## Cut list

If a milestone slips, drop in this order:
1. Could items (U9, the ablation run, Ollama explanations), and self-learning from its end: Meko's Self-learning, the rule boosts, then sequence patterns
2. Replay (U6)
3. Public static demo (U7). Record the video from a local run instead.
4. Case notes (L5, U8)
5. Patterns library beyond the bare approval queue (U4)

Never cut any of these. They are what the judges score:
- the OFF baseline
- the learning loop (L1–L4)
- traces and the allow ledger (C3–C5)
- memory hygiene (R8)
- the results table
- the video

## Demo video script (under 5 minutes)

| Time | Scene |
| --- | --- |
| 0:00–0:20 | **Problem:** a takeover happens in small steps, and each step is seen by a different system |
| 0:20–0:50 | **Setup:** four agents and one shared memory in Meko; the two datapacks in the portal |
| 0:50–2:20 | **Live catch (s2):** support call with a weak check → reset. The step-up goes to the real owner's phone, so the caller can't pass, and the ₹1,80,000 transfer never happens. Signals light up across agents. |
| 2:20–3:05 | **Why:** open the alert, walk through the reason and the playbook passage, jump to the Meko trace |
| 3:05–3:50 | **Memory pays off:** s1's failed code approves its pattern; a week later s5 is stopped at the login, citing it, and that proves the pattern |
| 3:50–4:30 | **Numbers:** Meko ON vs OFF on held-out seeds: prevented, caught early |
| 4:30–4:40 | **Close:** repo and demo links |

## Submission checklist

- [ ] Demo video under 5 minutes (link)
- [x] Public GitHub repo with an open-source licence (MIT)
- [ ] README: setup instructions, architecture, how Meko is used, results table (prevented and caught early, per chain)
- [ ] Docs: PRD, design, methodology, at least 4 trace walkthroughs
- [ ] Public demo link (Should)
- [ ] Submitted on HackerEarth before Jan 15

## Working rhythm

- Each milestone ends with a commit and an updated status list in the README.
- Check scope against this plan every Sunday. Move anything late down the cut list instead of stretching the milestone.
