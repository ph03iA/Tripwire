# Tripwire

Account-takeover detection for a payments app, where every agent remembers what the others saw. Four detection agents share risk signals through [Meko](https://mekodata.ai/) memory. A decision agent answers ALLOW, STEP-UP or BLOCK and explains each answer in a Meko trace. When an attack is confirmed, by a failed code, a reported loss or a person, its pattern becomes a Meko learning, so the next attacker with the same playbook is stopped sooner. ContextCon 2026 entry, Theme 3 "Remember the Attacker".

- **Demo:** [ph03ia.github.io/Tripwire](https://ph03ia.github.io/Tripwire/). It's the dashboard over the recorded runs, with no server and no keys behind it.
- **Video:** with the submission (M7).
- **Cost:** nothing. Meko's free tier, the free tiers of Gemini and Groq, and an OFF mode that needs no account at all.

## The problem
A takeover happens in small steps: a burst of failed logins, a new device, an email change, a payout. Each step is seen by a different system, and none of them looks bad on its own. By the time someone connects them, the money is gone. Next week the same attacker comes back with the same tools, and nothing remembers them.

## How it works
```mermaid
flowchart TD
  gen["Generator<br/>seeded events, labels kept apart"] --> run["Runner<br/>replays the stream in time order"]
  run --> det["Detection agents<br/>login · device · transaction · support"]
  db[("PGlite event store<br/>device and payee graph")] --- det
  det -- "risk signals" --> sig[("Meko memory<br/>signals datapack")]
  sig -- "memory_search" --> dec["Decision agent<br/>ALLOW · STEP-UP · BLOCK"]
  kb[("Meko knowledge base<br/>playbooks · risk rules · policy")] -- "knowledgebase_search" --> dec
  dec -- "reasoning and plan" --> conv[("Meko conversations<br/>case files · traces · allow ledger")]
  dec -- "the answer" --> run
  run -- "a case closes" --> ana["Analyst agent<br/>drafts the pattern"]
  ana -- "artifact_put" --> art[("Meko artifacts")]
  art --> ok{{"Approved by evidence<br/>or by a person"}}
  ok -- "memory_add · memory_promote" --> pat[("Meko learnings<br/>patterns datapack")]
  pat -- "recalled where one could match" --> det
  run -- "run record" --> dash["Dashboard"]
  %% a hidden link: it lays the learning loop out beside the decision path, not above the agents
  det ~~~ ana
```

- **Detection agents.** The login, device, transaction and support agents each score the events they own, with rules over the event store. When a score is high enough, the agent writes a risk signal to Meko memory, where the other agents read it. With `--agents llm`, a free-tier model also reviews every event in batches and adds what the rules miss. The rules stay the floor.
- **The decision agent** runs on sensitive events and strong signals. It searches Meko for the signals on the account, device, IP and payee, combines their risk, and answers by the step-up policy. With `--agents llm`, a model weighs the same evidence inside guardrails that code enforces: it can't block without the rules' evidence, it can't allow what the rules would block, and it never sees the browser string, which an attacker could write instructions into.
- **The runner** replays the stream and plays out each answer. A STEP-UP sends a code, which the owner passes and the attacker fails. A BLOCK locks the device out. If it comes back to that account, it gets one recovery code: a pass undoes the block, and a failure keeps the device out.
- **The learning loop.** When a case closes, the analyst agent drafts its pattern as a Meko artifact. A failed code or a reported loss confirms the attack, and Tripwire approves the pattern by itself. A block confirms nothing until the device's recovery code does, and a passed one rejects the draft. Whatever is still open waits for a person. An approved pattern is promoted to a Meko learning. The agents recall approved patterns where one could match (a login from a rare browser, a payment to a new payee, the last step of a sequence), and code checks the match. A pattern Tripwire approved starts on probation: a match asks for a code, and can't block until one fails it. If the owner passes the code, the pattern is retired. A reported loss also teaches the rules: the ones that saw it weigh more from then on, but can't block with the extra weight, and lose it when a customer passes a code it asked for.
- **The dashboard** plays a recorded run back. It has the live feed, each decision taken apart, each account's timeline, the patterns, and Meko ON against OFF.

## How Meko is used
| Meko part | What Tripwire does with it | Calls |
| --- | --- | --- |
| Memory | The agents' risk signals, shared as they happen. Each decision searches them by account, device, IP and payee. | `memory_add`, `memory_search` |
| Learnings | An approved pattern is saved in the run's patterns datapack and promoted to Collective Memory. The agents search for it at the events it could match, and code checks it against what's visible there. | `memory_add`, `memory_promote`, `knowledgebase_search` |
| Knowledge base | Five fraud playbooks, the risk rules (rendered from the agents' code) and the step-up policy. Each STEP-UP and BLOCK quotes the playbook and policy passages its searches return, with their document IDs. | REST upload, `knowledgebase_search` |
| Conversations | One conversation for the run and one per case. Every STEP-UP and BLOCK is a turn with its `reasoning` and `plan`, read back to confirm it arrived, and a daily allow ledger explains every ALLOW. | `conversation_create`, `conversation_add_message`, `conversation_get` |
| Decision traces | Each search carries its case's `conversation_id`, so a decision's trace in the Meko portal shows every retrieval behind it. | `conversation_id` on every search |
| Artifacts | The analyst's pattern drafts and incident reports, versioned, so nothing unconfirmed enters memory. | `artifact_put` |
| Hygiene | Meko mines conversation turns into memories. After a run, Tripwire waits for that to finish, deletes what was mined, and checks that only the run's signals are left. | `memory_get_all`, `memory_delete_all`, `memory_delete_by_id` |
| Datapacks | `tripwire-signals` is cleared at the start of each run. `tripwire-patterns` holds the knowledge. Each learning run makes its own patterns datapack, because a promoted pattern can't be deleted through the API. | REST |

**How sharing works.** Every agent uses the same Meko account, each under its own agent ID, and `memory_search` returns all their memories in a datapack. Collective Memory holds only approved patterns.

**Not used:**
- **AMP (Postgres in the datapack)** is on the Free plan, but the event store stays in PGlite on your machine. There are three reasons:
  - OFF mode must make no Meko calls;
  - every history query would cross the network, thousands per run;
  - reaching AMP from a laptop needs a public endpoint with an IP allow list.
- **Self-learning** (`selflearning_status`) was a Could, and it was cut for time.

## Results: Meko ON vs OFF
<!-- results:start -->
No held-out runs are recorded yet. The live batch on seeds 101–105 fills these tables (M6).
<!-- results:end -->

### Seed 42: the repeat attacker
This is seed 42's recorded learning run, which the demo opens on. It's a dry run: the in-process stand-in for Meko answers it, so it shows the logic and not Meko's retrieval.

1. **s1 gets caught.** s1 sprays failed logins across 16 accounts from a rare browser and gets into acc_0014. A STEP-UP at the email change stops it: phase 3 of 4, one phase before the money ([the decision](https://ph03ia.github.io/Tripwire/#/r/42-dry-2026-12-24T23-05-24-165Z/decision/evt_000482)).
2. **Its pattern is drafted.** When s1's case closes, the analyst agent drafts the pattern: the rare browser string, and the spray, with failures about 40 s apart.
3. **Tripwire approves it, from evidence.** The attacker failed the code, which confirms the attack. The pattern would have matched no other account's login, so it's approved at once, on probation ([the patterns](https://ph03ia.github.io/Tripwire/#/r/42-dry-2026-12-24T23-05-24-165Z/patterns)).
4. **s5 comes back.** On Nov 10, s5 returns with the same browser, against acc_0076. At its login, the device agent's search returns s1's pattern, and code finds the same browser string and a spray of 13 accounts in the hour before. With the new device, whose rule a loss reported that morning had boosted, the risk is 0.96. A pattern on probation can't block, so the login gets a code, and the attacker fails it. That's phase 2 of 4, two phases before the money ([the decision](https://ph03ia.github.io/Tripwire/#/r/42-dry-2026-12-24T23-05-24-165Z/decision/evt_001436)).
5. **The pattern is proven.** From then on, a login that matches it is blocked.

**Without learning:** s5 gets in and is stopped at the email change, as s1 was.

**No look-alike matches:** four customers share s1's browser string, but none has the spray, so none matches.

The [replay](https://ph03ia.github.io/Tripwire/#/r/42-dry-2026-12-24T23-05-24-165Z/feed) has every chain's stop as a chapter. The [metrics](https://ph03ia.github.io/Tripwire/#/r/42-dry-2026-12-24T23-05-24-165Z/metrics) put it beside the same stream without Meko: 8 of 9 chains stopped with Meko, 4 of 9 without. The live runs of seed 42 so far are in the [results](docs/results.md), with what each part of the learning changes.

## Method
- **Meko OFF and ON.**
  - **OFF:** each agent sees only its own signals, in process, and nothing calls Meko.
  - **ON:** every agent's signals go through Meko memory, and the decisions search them, with traces, the knowledge base and learnings.
  - The stream, the agents and the rules are the same in both, so only shared memory differs.
- **Dry and live.**
  - **Dry** (`--meko dry`) runs the ON pipeline against an in-process stand-in for Meko. Its searches find every matching signal, and it counts the calls a live run would make without spending any.
  - **Live** (`--meko on`) uses the real Meko account.
  - The held-out results are live.
- **Tuning on seed 42 only.** The rules and thresholds were tuned on seed 42. The held-out seeds, 101–105, run in two ways:
  - **Dry, to count:** on 2026-12-06, to measure the quota the live batch needs, and since 2026-12-25 before and after each part of the self-learning work, to report what it changes. That work was planned on seed 42's runs, and nothing is tuned on the held-out seeds (D5).
  - **Live, for the results:** on frozen code. Each run record names the commit it ran on.
- **Approval from evidence.** Learning never sees the labels. It sees what the app would see for itself: a one-time code passed or failed, and a loss the customer reported a simulated day later. A failed code or a reported loss approves the case's pattern, unless the pattern would have matched an event whose owner passed a code, or counts on a sequence that other accounts followed too. A BLOCK gets no answer back, so its draft waits until the blocked device comes back: failing its recovery code confirms the attack, and passing it rejects the draft. If the device never comes back, a person decides, on the dashboard's patterns page or with `npm run approve`.
- **One live run per seed.** Meko's free quota allows one live learning run per held-out seed: about 300 memory searches each, out of 2,688 left for everything. The OFF runs are free. A re-run of one seed, to check that the results are stable, runs only if the quota allows.
- **Limits.**
  - The scenario structure is fixed: seeds vary the timing, amounts, entities and background traffic, not the attacks' shape.
  - All data is synthetic.
  - Codes never lie here: owners always pass and attackers always fail. So one code is enough to confirm an attack, to prove or retire a pattern, or to undo a boost. Real customers mistype codes, and some attackers get hold of them, so real traffic needs more than one.
  - For quota, two runs were dropped: the AI agents' live learning run and an ON run without learning. The AI agents' live evidence is seed 42's Dec 5 run ([results](docs/results.md)).

## Run it
You need Node 22 or later. From a clean clone, with an empty npm cache, this took about 20 seconds on 2026-12-06:

| Step | Time |
| --- | --- |
| Clone | 1.3 s |
| `npm ci` | 10.7 s |
| The OFF replay | 4.5 s |
| The API answering | 1.7 s |
| The dashboard answering | 1.2 s |

```bash
git clone https://github.com/ph03iA/Tripwire.git && cd Tripwire
npm ci
npm run replay -- --seed 42 --meko off   # the agents over seed 42's stream → runs/<run id>.json
npm run serve                            # the dashboard's API on 127.0.0.1:8787
npm run dashboard                        # in a second terminal: http://127.0.0.1:5173
```
OFF mode needs no account, no keys and no network after `npm ci`.

```bash
npm run generate -- --seed 7 --out data/seed7   # a seeded stream, with its labels in their own file
npm run replay -- --seed 42 --meko dry   # the ON pipeline against an in-process Meko: the calls a live run needs, for free
npm run replay -- --seed 42 --meko on    # the real Meko account: spends quota
npm run replay -- --seed 42 --agents llm # the AI agents, with any --meko mode: spends free Gemini and Groq quota
npm run results                          # the results tables above, from the records in recorded/
npm run build:demo                       # the static demo: the dashboard and recorded/ as files
npm test && npm run typecheck && npm run lint
```

**Live runs (`--meko on`):**
- They need `MEKO_API_KEY` in `.env`, the `tripwire-signals` and `tripwire-patterns` datapacks, and the knowledge uploaded (`npm run upload-knowledge`).
- A run checks itself with the dry pass first. It refuses to start if it would break the per-run ceiling or go over what's left of the quota, which it counts from every call it has logged.
- A run on seed 42 makes about 700 Meko calls and takes about 10 minutes.

**The AI agents (`--agents llm`):**
- They need `GEMINI_API_KEY` and `GROQ_API_KEY`; the free tiers are enough.
- A run counts its model calls first, and refuses to start when today's free quota can't hold them.
- Only synthetic events are sent. Google uses free-tier prompts to improve its products.

Every command is in [AGENTS.md](AGENTS.md).

## Docs
| Doc | What's in it |
| --- | --- |
| [PRD](docs/prd.md) | Problem, goals, requirements, how Meko is used, evaluation |
| [Build plan](docs/plan.md) | Milestones to Jan 15, week-1 checks, quota budget, video script |
| [Engineering spec](docs/engineering-spec.md) | Module map, contracts, rules, testing, CI, PR workflow |
| [Technical design](docs/design.md) | Layout, agents, event schema, scenarios |
| [Meko API notes](docs/meko-api.md) | How Meko is called from TypeScript, and the plan's limits |
| [Week-1 checks](docs/spikes.md) | What the live Meko API does: answers to K1–K11 |
| [Production plan](docs/production-plan.md) | Six parts from a replay to a service, and what code can't give |
| [The live API](docs/live-api.md) | How a payments app asks Tripwire about its own events |
| [The desk](docs/desk.md) | Where a fraud team watches it and reviews its cases |
| [Running Tripwire](docs/running.md) | The live service on a server: Docker, metrics, backups, and what to do when something goes wrong |
| [Results](docs/results.md) | Seed 42: the rules and the AI agents, with Meko OFF and ON, and what Meko's memory did |

## Status
Milestones are in the [build plan](docs/plan.md).
- [x] M0: Meko account, datapacks, week-1 checks; generator with all six scenarios, decoys and account profiles
- [x] M1: event store, knowledge docs and their upload, runner, the four detection agents (OFF mode)
- [x] M2: live slice: shared signals, decision agent, traces, hygiene audit; s2 stopped at the reset in live runs
- [x] M2.5: AI agents on free-tier models, on top of the rules and inside guardrails
- [ ] M3: analyst agent, approvals → learnings, s5 stopped at its login with s1's pattern. Built and met in dry runs; the live check is the first run of M6's live batch.
- [x] M4–M5: dashboard: replay, alert view, account timeline, patterns and approvals, metrics
- [ ] Self-learning: patterns approved from evidence, then proven or retired by later codes; recovery codes after a block; learning from an attack that got through. Meko's own Self-learning waits for a live check.
- [x] Production: the live API, the analysts' desk, and [running them on a server](docs/running.md)
- [ ] M6: static demo, results renderer and accessibility pass done; the live batch, the held-out results and the trace walkthroughs to come
- [ ] M7: demo video, submit

## Licence
[MIT](LICENSE).
