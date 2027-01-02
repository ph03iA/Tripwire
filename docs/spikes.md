# Week-1 checks: what Meko actually does

These are the answers to K1–K11 from the [build plan](plan.md#week-1-checks). They were run on 2026-11-23 against the Free plan with `npm run spike -- <check…>` (`packages/engine/src/meko/spike.ts`), corrected on 2026-11-24 after a review, and completed on 2026-11-26 with the portal checks.

Every check writes only to a disposable `tripwire-spike` datapack, which the script finds by name and never creates. The raw answers stay in `runs/spike/` on the machine that ran them (git-ignored), with the account owner's name and email removed. Answers from any other datapack aren't saved.

## Answers

| ID | Question | Answer | What it changes |
| --- | --- | --- | --- |
| K1 | Is a signal found, by its ID, when another agent searches a linked entity, and how fast? | **Yes, on the first search.** The device agent's `memory_add` returned the stored memory with its ID. The login agent's search for the device, started right after the write returned, found it on the first poll, 1.1 s later. That is one sample, so it sets no upper bound on indexing time. The text is stored verbatim and the metadata comes back on search. | A7 held in the one run measured. The runner keeps A7's bounded wait and records a timeout as an outcome. |
| K2 | Can each run start clean? | **Yes, two ways.** `memory_search` with `run_id` set to a conversation ID returns only memories written with that `conversation_id`: run B found 4 of 4, run A 1 of 1, and the unscoped search found 5. `memory_delete_all` with `agent_id` and `run_id` deleted exactly 1 memory per agent (`complete: true`), and run A's signal stayed. | Each ON run gets a run conversation. Signals are written with it and recalled with `run_id` set to it, so runs never see each other's signals. |
| K3 | Which search returns promoted patterns? | **`knowledgebase_search`, at once (2.1 s).** `memory_search` doesn't, because promotion moves the memory out of the private store. `context_search` doesn't either: its `knowledge_base` bucket stayed empty for 50 s. The hit has `metadata_filters.source: "memory"`, the promoted memory's ID, and the approval conversation's ID as its `document_id`. | Patterns are searched with `knowledgebase_search`. `source: "memory"` separates a learned pattern from a playbook passage. |
| K4 | What does promotion need, and how is it confirmed? | **Only a link to a conversation.** Promoting straight after `memory_add` worked: `inserted_ids` held the ID, and the promoted list (`memory_get_all` with `promoted: true`) showed it at once. A second promote returned the ID in `not_found_ids` and changed nothing. Afterwards `memory_get_by_id` answers `not_found`. MCP's `memory_promote` does the same job as REST `POST /promote-memories`. | Promote once and confirm in the promoted list. After an unknown outcome, check the list before promoting again. |
| K5 | Is AMP Postgres on the Free plan? | **Yes, capped at 0.5 vCPU.** `amp_core_budget`: tier `free`, `max_cores` 0.5, none used, no clusters. Nothing was created: that's your call. | Recommendation: keep PGlite for the event store. OFF mode must make no Meko calls, every history query would cross the network (thousands per run), and reaching AMP from a laptop needs a public endpoint with an IP allow list. Since 2027-01-02, AMP is for what a live run leaves behind: its decisions, filed once it's over (R9). |
| K6 | What does Meko extract from a trace turn, under which agent ID, and how fast? | **One memory per turn, from the user turn, within 30 s.** Input "Decision requested for event evt_k6a." became "On November 23, 2026, User requested that a decision be made regarding event ID 'evt_k6a'…". It was saved under the conversation's agent ID (`tripwire:decision`) and tagged with the case conversation. Nothing came from `output`, `reasoning` or `plan` in 5 minutes. The K10 ledger turn, sent twice with one seed, left 2 such memories, so extraction may run once per call. | Trace and ledger turns do create memories, so the R8 audit is needed. Recall is unaffected, because it filters by the run conversation. The end-of-run audit deletes every `tripwire:decision` memory: that agent writes turns but never writes memories itself. |
| K7 | Can promoted patterns be deleted? | **Not through the API, but yes in the portal.** `memory_delete_by_id` answers `memory_is_promoted`. `knowledgebase_delete_document` with the pattern's `document_id` answers `NOT_FOUND`, and the pattern isn't in the REST file list. On 2026-11-26 the owner deleted it on the datapack's **Collective Memory** page, and a `knowledgebase_search` afterwards found nothing. | Each evaluation run still gets a fresh patterns datapack (R5), because the reset can't be scripted. Clearing a datapack by hand in the portal is the fallback if the slots run short. The API call behind the portal's Delete button is unknown. |
| K8 | How fast do runs use the quota, and when does it reset? | **Meko counts exactly what the client sends, but the Free search caps are 1,000 memory searches and 1,000 KB searches a month, not 10,000 retrievals.** The portal's Usage page on 2026-11-26 matched the spike's attempts log: 17 of 1,000 memory searches, 10 of 1,000 KB searches, 5 of 1,000 conversation messages, 7 of 10,000 memory adds, 4 of 10 datapacks. `context_search` isn't on the page. Meko's own memory extraction counts as neither a memory add nor Workbench tokens (0 of 10 M). Each call takes 0.3–2 s (table below), so an ON run is bound by latency: about 800 searches and 120 conversation calls take roughly 15–20 minutes. | An ON run's searches must fit 1,000 memory and 1,000 KB searches a month, so Free fits about one full ON run a month ([budget](plan.md#meko-quota-budget)). The M2 dry run measures each kind. Every spike run appends its attempts to `runs/spike/attempts.jsonl`, and K8 adds them up. The reset date is still unknown. |
| K9 | Does Node connect with our headers? | **Yes.** The MCP SDK lists 57 tools with `Authorization` and `User-Agent`, and REST `GET /datapacks` answers. `datapack_create` and the `amp_*` tools answer `conversation_id_required`, although their schemas mark it optional. `conversation_create` works without one. Every other tool was always called with one, so whether it needs it is unknown. | Every call except `conversation_create` carries a `conversation_id`. A conversation needs a datapack, so datapacks are created over REST (`POST /datapacks`; a repeated name answers 409). Tools answer with a JSON string, and some failures come inside it as `{"error": …}`. The client raises both. |
| K10 | How large can one conversation message be? | **150 lines (13,149 characters) are stored whole.** `conversation_get` shows the turn after about 8 s, because the write runs in the background. The same `seed` sent twice returns the same message ID and stores one message. The same `session_id` given to `conversation_create` twice returns the same conversation. A 32-hex `session_id` comes back unchanged as the conversation ID, and `conversation_get` on an ID that was never created answers `not_found` (checked 2026-11-24). | One allow-ledger turn per day fits (C5). Conversation writes carry a `seed` or `session_id`, so a retry stores nothing new. A retry still has a side effect: each call can be extracted into a memory of its own (K6). A turn whose 3 attempts all fail is looked up before the run carries on ([spec](engineering-spec.md)). |
| K11 | Do searches tagged with a case's `conversation_id` show in its trace, including searches in another datapack? | **Yes, in the trace of the datapack each search ran in.** Re-run on 2026-11-24 with case `a1778ae4…` in `tripwire-spike`. Its trace (portal: Observe) holds `conversation_create`, `memory_search` and `knowledgebase_search` from `tripwire-spike`. The `knowledgebase_search` in `tripwire-patterns` appears only in that datapack's Observe, under a trace with the same ID. The first run, on 2026-11-23, searched the account's default datapack instead, which the spike shouldn't touch. | A case's trace in `tripwire-signals` shows its signal searches and turns. Its pattern and playbook searches show in `tripwire-patterns` under the same case ID. The trace walkthroughs (DOC2) show both views, and the decision record lists every search (C3). |

## Other things learned

- `memory_search` drops rows under a raw similarity of 0.2, but anything above that comes back even when it's unrelated. K3's search for a card-testing pattern returned K1's device signal at 0.32. So the ON store's entity match is required, not optional.
- **M3's recall check (2026-12-05, `npm run spike -- recall`)** repeated the 79 decision searches of that day's live AI run that should have returned an earlier rule signal, on the run's 328 signals in `tripwire-signals`. Rule signals found: 3 of 103 at limit 20, 7 at 50, 13 at 100. Model signals took 92–96% of the results at every limit. After deleting the run's 148 model signals under 0.7, the 35 left still took 92% at limit 20, and 6 of 103 were found. Meko returned the full 50 and 100 in the same time as 20 (median 0.8 s). So model signals now go under their own conversation, which recall doesn't search, and the limit is 50. The check deleted only that run's memories, which the next ON run deletes anyway.
- **M3's learning check (2026-12-05, `npm run spike -- learning`)** made a learning run's datapack the way a run does: `POST /datapacks`, then the 7 knowledge files uploaded and indexed, in 56 s. The run's probe search found a document chunk and no learned pattern.
- **M3's artifacts check (2026-12-05, `npm run spike -- artifacts`)** filed a small JSON file with `artifact_put` in the learning check's datapack, under a conversation from `tripwire-spike`, as a run files a case's draft under its case. The answer's `content_hash` is the SHA-256 of the bytes. The same bytes came back as the same artifact, changed bytes as a new one, and `artifact_get` by the hash returned the bytes. No memory appeared in that datapack within 40 s.
- Some answers carry the account owner's name and email: `memory_get_all` rows and `GET /datapacks`. Raw answers are never logged.
- Datapack names are unique per account (409 on a repeat), and `GET /datapacks?name=…&limit=1` finds one by exact name.
- REST allows 60 requests a minute per key (burst 10, `Retry-After: 60`) and 10 a second per IP.
- A turn whose user input is a fixed line with no facts leaves no memory: the first live ON run's 39 trace and ledger turns left none (2026-11-26). K6's turn, which named an event, left one. The R8 audit still runs after every ON run.
- `conversation_create` and `memory_get_all` aren't counted in the quota: the spike sent 15 and 19 of them, and the Usage page counted only the 5 `conversation_add_message` calls and the 17 memory searches. So an ON run can open a case conversation for every account it touches.
- The portal's Conversations list shows only conversations that have a message. Observe (Langfuse) shows every trace, and its times are in the viewer's local time zone.
- Each `conversation_add_message` trace includes Meko's own memory extraction: "Create a new memory in Mem0", with OpenAI embedding and generation spans and an estimated cost (2 calls, about 16,000 tokens for the K10 ledger turn sent twice). Tripwire makes no LLM calls, so the README and the trace walkthroughs must say these spans are Meko's.

## Latency

Single calls from the development machine to Meko Cloud, as measured by the spike:

| Call | Time |
| --- | --- |
| `memory_add` | 0.5–0.8 s |
| `memory_search` | 0.8–1.3 s (once 6 s) |
| `knowledgebase_search` | 0.6–2.1 s |
| `context_search` | 1.4–3.0 s |
| `conversation_create` | 0.3–1.6 s |
| `conversation_add_message` | 0.5–0.7 s (readable after about 8 s) |
| `memory_get_all`, `memory_delete_all`, `memory_promote` | 0.3–0.4 s |
| `artifact_put`, `artifact_get` | 0.3–0.4 s |

## Datapacks: budget

The brief asks for separate datapacks for raw signals and confirmed patterns ([PRD §1](prd.md#challenge-coverage)), so there are two working datapacks:
- `tripwire-signals`: used by every ON run, in development and evaluation. Each run's signals are kept apart by its run conversation (K2).
- `tripwire-patterns`: playbooks, rules, policy, and the patterns approved during development.

Both were created on 2026-11-24.

Promoted patterns can't be deleted through the API (K7), so each evaluation run gets a fresh patterns datapack. The 5 held-out seeds plus the stability re-run make 6.

The Free plan allows 10 datapacks, ever, and this uses all of them (the Standard tier, since 2026-12-05, allows 50):
- the default one and `tripwire-spike`;
- the 2 working datapacks;
- 6 for evaluation.

5 are used: M3's learning check made `tripwire-patterns-20261205152702`. Each learning run makes one more (M3 plans 2 to 4). On the Free plan none would be spare, but three things soften that:
- An evaluation run that fails before promoting a pattern leaves its datapack clean. The R5 probe search shows it, so the datapack can be used again.
- A patterns datapack can be cleared by hand on its Collective Memory page and reused (K7).
- Dropping the stability re-run would free one.

## Still open

- The day the monthly quota resets. **Answered on 2026-12-11:** on the Standard tier, the Usage page says January 1 (UTC), and it showed 0 of 5,000 memory searches used. On the Free plan the page didn't show it, and it wasn't the 1st: on 2026-12-02 the November count was still running, and Meko refused the search after the 1,000th with `free_tier_limit_reached`. The quota guard (`runner/quota.ts`) assumed the 1st, so it let that run start. The upgrade to Standard on 2026-12-05 didn't reset it either: the Usage page still showed the 1,001 memory searches and 195 KB searches logged since 2026-11-23. The guard then counted the last 31 days. Since 2026-12-06 it counts every call it has ever logged.
- Who signs the certificate of an AMP server, and whether its login may create tables: Meko's docs don't say. **Answered on 2027-01-03** ([below](#databases-were-off-on-2027-01-02)): AMP's own authority, so the address needs its file, and yes.

## Databases were off on 2027-01-02

The owner had approved creating the signals datapack's Postgres (R9), and Meko's live server didn't offer it. Nothing was created.

| Asked | Answer |
| --- | --- |
| MCP, its list of tools | 49 tools, and none starts with `amp_`. On 2026-11-23 they were there, and K5 used two of them |
| MCP, `amp_core_budget` and `amp_cluster_list` | `Unknown tool` |
| REST, `GET /datapacks/{id}/amp/core-budget` and `/amp/clusters`, both in [Meko's API description](https://api.mekodata.ai/swagger/index.html) | 404, as for a path that doesn't exist. The datapack itself answers 200 |
| REST, the datapack's `datapack_ysql_connection_string` | Empty, as the API's docs say. Another page says every datapack has a built-in Postgres with a connection string, but not where to find it |

Meko's docs still say that Meko Cloud turns these tools on. Its team explained it on its Discord on 2026-12-31, answering a ContextCon question: "We've temporarily disabled AMP access on Meko Free/Standard tiers." Until it's back, they suggest a free account at cloud.yugabyte.com. YugabyteDB's docs call the database there [Serverless Postgres](https://docs.yugabyte.com/stable/yugabyte-cloud/serverless/), and the server that manages it the AMP MCP Server. One small cluster is free, without a card. It's outside the datapack.

The owner opened that account on 2027-01-03, and R9 has been live there since. It's the same AMP: "AMP Root CA" signs its server's certificate.

| Checked on 2027-01-03 | Result |
| --- | --- |
| The server | PostgreSQL 19.0. CI's is 18 |
| Its certificate, before any password was sent | Accepted with the file that the console's Connect window offers. Refused without that file, and for another host name. So the address needs `sslrootcert=<file>` |
| Its login, `admin` | Not a superuser, but it may create tables |
| The five held-out live runs | 1,370 decisions filed, each with the ID of its Meko conversation. The answer is [the one in the results](results.md#which-rules-ask-for-the-codes), and filing them again changed nothing |
| Speed, from the owner's laptop | About 0.3 s a query, and 14 s to file all five and ask |

Not known: whether it's paused when nobody uses it. YugabyteDB's docs say so of an older free kind, the Sandbox, and nothing about this one.
