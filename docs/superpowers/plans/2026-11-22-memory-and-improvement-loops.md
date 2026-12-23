# Memory and Improvement Loops Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the swarm's memory work in normal UI use, let graph loops stop when the work is accepted, record whether runs were good, and reuse lessons from good runs.

**Architecture:** Four phases, one PR each, in order. Phases 1 and 2 are independent; phase 4 needs phase 3. Outcomes live in `history.json` (`_outcome`). Lessons get their own pgvector table behind the RAG sidecar, so they never mix with raw `chunks`. The coordinator does the LLM call; the UI only calls endpoints.

**Tech Stack:** C++17 coordinator (httplib, nlohmann json), Python 3.11 aiohttp sidecar, pgvector, React/Vitest. No new dependencies.

**Spec:** the four steps agreed in the 2026-11-22 session:
1. Connect existing memory: save from the streaming route, add a memory control to the UI.
2. A critic's SHIP verdict ends graph rounds early.
3. Record outcomes: thumbs up/down or a test result, persisted per run.
4. After a run, an agent writes a short lesson. Only lessons with good outcomes are stored and retrieved for similar prompts.

## Global Constraints

- Files at most 300 LOC. `Workspace.jsx` is exactly 300 and `coordinator_routes_architect_stream.cpp` is 284: extract before adding.
- Every `catch`/`except` logs. Validate every external input. Async UI actions show loading, success and error.
- Layer rules: `npm run lint`. UI calls only `UI/src/api/client.js`; compute does no file I/O; SQL migrations live in `DATA/migrations/rag/`.
- pgvector stays, with no sqlite-vec. No file ingest; `--no-index` is untouched.
- A memory or lesson failure never fails or delays a run.
- Tests only in `TESTS/` (gitignored); never `git add -f`. Run `TESTS/run.sh <layer>`; one C++ test: `bash TESTS/compute/cpp/one.sh test_x`.
- **Commit only when the user asks**, with no Claude attribution. Read and append `.cursor/rules/claude-coordination.mdc` before git work. Branch each phase from `main-1` in a worktree.
- Colours and spacing come from existing tokens.

## Decisions to confirm

| # | Decision | Plan's choice |
|---|---|---|
| D1 | UI Save default | **On** (matches the server's existing default). It means UI answers start being stored in local pgvector. |
| D2 | UI Recall default | **Off**, remembered per browser. |
| D3 | Lessons default | **Off**, with a separate toggle from Recall. |
| D4 | Who writes lessons | `coordinator.lessons.agent`, else the mode's synthesizer, else the first live agent in the run. |
| D5 | Lesson trigger | Thumbs up (or a passing test) while Lessons is on. Thumbs down stores nothing and deletes that run's lesson. |
| D6 | Retiring | A lesson is no longer recalled once `downs - ups >= 2`. |

Not in scope: training models, changing prompts or routing automatically, and persisting the RL trajectory buffer (its score does not measure correctness). Also not changed: `agent://<session>/<agent>` keeps only an agent's **latest** answer per session, because `session_export.py` parses that key. Keeping every turn is a separate change.

## Review Focus

1. **Sidecar or pgvector down**: run completes normally and one error is logged; a lesson request shows an error (Tasks 1, 7).
2. **User stops a run mid-answer**: the partial answer is not saved to memory (Task 1).
3. **"SHIP after fixing X" / "SHIPPING this is a mistake"**: not a SHIP (Task 3).
4. **Clicking up, then down, then up**: the outcome is the last click, and lesson counters move by the difference, never double (Tasks 5, 9).
5. **Recalled text too large for a small context slot**: the block is capped, and the user's prompt is never cut (Tasks 2, 8).

---

## Phase 1: connect memory

### Task 1: Save streamed runs

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/rag_agent_ingest.h`
- Modify: `coordinator_routes_dispatch_post.h` (move ingest out), `coordinator_routes_dispatch.cpp`, `coordinator_routes_architect_stream_parse.h`, `coordinator_routes_architect_stream.cpp`, `coordinator_routes_architect_persist.{h,cpp}`, `coordinator_routes_mlx.cpp`, `coordinator_routes_mlx_dispatch.cpp`
- Test: `TESTS/compute/cpp/test_rag_agent_ingest.cpp`, `test_stream_parse.cpp`

**Interfaces (produces):**
- `std::vector<nlohmann::json> rag_ingest::payloads(const std::string& session_id, const std::map<std::string,std::string>& outputs)` (pure)
- `void rag_ingest::post_async(std::vector<nlohmann::json>)`: one detached thread posting in order, replacing one thread per agent; URL from `RAG_INGEST_AGENT_URL`, else `stack_ports::rag()` as today
- `StreamRequest::save_to_rag` (`bool`, default `true`)
- `persist_stream_run(..., bool stopped = false, bool save_to_rag = true)`

- [ ] **Step 1: Failing tests**
```cpp
auto p = rag_ingest::payloads("sess-1", {{"coder","ok"},{"empty",""},{"blank"," \n"}});
CHECK(p.size() == 1 && p[0]["agent_id"] == "coder" && p[0]["response"] == "ok");
CHECK(rag_ingest::payloads("", {{"coder","ok"}}).empty());
// test_stream_parse
CHECK(stream_parse::parse(R"({"prompt":"x"})").save_to_rag);
CHECK(!stream_parse::parse(R"({"prompt":"x","save_to_rag":false})").save_to_rag);
```
- [ ] **Step 2:** `bash TESTS/compute/cpp/one.sh test_rag_agent_ingest`. Expected: FAIL, header missing.
- [ ] **Step 3:** Implement. `persist_stream_run` ingests after `record_run` when `save_to_rag && !stopped`. Both MLX routes pass their parsed flag. Non-streaming dispatch calls the same helper.
- [ ] **Step 4:** Contract tests in `TESTS/contract/python/test_stream_rag_ingest.py` with a fake `/ingest-agent`: a streamed run posts one body per answering agent; `save_to_rag:false` posts none; a cancelled run posts none; a refused port still ends with `event: done` and logs `rag ingest`.
- [ ] **Step 5:** `TESTS/run.sh compute contract` and `npm run lint`. Expected: all pass. Request commit approval.

### Task 2: Memory control in the UI

**Files:**
- Create: `UI/src/layouts/coordinator/WorkspaceMessages.jsx` (the `cf-session__body` message list, moved as is), `UI/src/hooks/useMemoryPrefs.js`, `UI/src/layouts/coordinator/MemoryControl.jsx`
- Modify: `Workspace.jsx`, `useSubmitHandlers.js:26`, `rag_client.cpp`, the coordinator stylesheet
- Test: `TESTS/presentation/hooks/useMemoryPrefs.test.jsx`, `TESTS/presentation/layouts/MemoryControl.test.jsx`, `TESTS/compute/cpp/test_rag_block_cap.cpp`

**Interfaces (produces):**
- `useMemoryPrefs(): { prefs: {save: boolean, recall: boolean}, setPref(key, value), submitOpts }`; storage key `cofiswarm-memory`; `submitOpts = { saveToRag: save, useRag: recall, ragTopK: 3 }`
- `rag::render_context_block(hits, size_t max_chars = 3000)`: drops whole hits from the end and logs the count dropped; a first hit over the cap is truncated

- [ ] **Step 1: Failing tests**
```jsx
expect(result.current.prefs).toEqual({ save: true, recall: false });      // nothing stored
// stored '{bad json' -> the defaults, and console.error called once
// after setPref('recall', true): localStorage holds it; submitOpts.useRag === true
// MemoryControl: two checkboxes, "Save answers" and "Recall past answers"
// submit in critic_debate with opts.useRag true sends use_rag:true   (useSubmitHandlers)
```
```cpp
CHECK(rag::render_context_block({hit(2000), hit(2000)}, 3000).size() <= 3000);
```
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The Python branch uses `opts.useRag ?? useRag`. `send()` merges `submitOpts`. Beneath the composer, when `lastMeta.rag` arrives, show "Recalled N past answers", or its `reason` if none were used.
- [ ] **Step 4:** Measure before choosing a distance cutoff: with the live stack, `POST /retrieve` for 10 related and 10 unrelated prompts and report both distance ranges. `min_score` 1.0 means no filter, so recall would always return something. Set `ragMinScore` in `submitOpts` from that data, with the user's agreement.
- [ ] **Step 5:** `TESTS/run.sh presentation compute`, `npm run lint`, then `/verify`: prompt, new session, Recall on, confirm the earlier answer is cited. Request commit approval.

### Task 2b: Same saving rules on every route

Added 2026-11-22 at the user's request, after the Task 1 review.

**Files:**
- Modify: `COMPUTE/cpp/yyyyy/cpp_core/src/modes/mode.h` (`is_error_response`), `COMPUTE/orchestration/orchestrate/service_orchestrate.py`
- Create: `COMPUTE/orchestration/orchestrate/agent_ingest.py` (`_ingest_agent_responses` moved here, keeping the service file under 300 LOC)
- Test: `TESTS/compute/cpp/test_rag_agent_ingest.cpp`, `TESTS/compute/python/test_agent_ingest.py`

**Interfaces (produces):**
- `is_error_response`: the third rule becomes "starts with `Agent <name> (Port ` and contains ` is not responding.`"; the other rules are unchanged
- `is_failure_text(text: str, agent_id: str) -> bool`: the same rules as C++ `rag_ingest::is_failure`
- `async ingest_agent_responses(session_id: str, agent_text: dict[str, str]) -> None`: tries every answer, then logs exactly one error naming the agents, count, URL and reasons

- [ ] **Step 1: Failing tests:** agent "a" with "Agent architecture: the port is not responding." is saved (C++ and Python); "Agent a (Port 8084) is not responding.", "Connection Error (a): x", "[a error] x" and "[inproc error] x" are not; blank text and an empty session post nothing; a refused port with two agents logs exactly one error; a 500 on the first answer still posts the second.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. **Step 4:** `TESTS/run.sh compute contract`, `npm run lint`. Request commit approval.

**Also (approved 2026-11-22): the backfill honours "Save answers: off".**
- Modify: `coordinator_run_record.h` (`RunRecord::save_to_rag`, `bool`, default `true`), `coordinator_routes_architect_persist.cpp`, `coordinator_routes_dispatch_history.h` and its caller, `coordinator_routes_history_fork.h`, `ccc_scripts/rag-backfill-sessions.py`
- Test: `TESTS/compute/cpp/test_run_record.cpp`, `TESTS/contract/python/test_stream_rag_ingest.py`, `TESTS/tooling/test_rag_backfill_sessions.py`
- `_save_to_rag: false` on the history entry and `save_to_rag: false` on the session run, written only when the user opted out **or** stopped the run. Absent means saved, so saved runs keep today's exact format
- Python modes: `POST /api/history/entry` accepts an optional boolean `save_to_rag` (`coordinator_routes_misc.cpp`; any other type gets the route's existing 400) and the UI's `saveOrchestrateHistory` path sends `save_to_rag: false` when Save is off
- A fork copies the mark from the history entry to its session run
- `iter_responses` skips runs where `save_to_rag is False`, and texts that `is_failure_text` rejects; `main` logs how many runs it skipped. Runs recorded before this change carry no mark and are still backfilled: say so in the script's docstring

- [ ] **Step 5: Failing tests:** a default run's records contain neither key; an opted-out and a stopped run carry both; a fork of an opted-out run carries the mark; a follow-up in an opted-out session still gets its context and never shows the mark as agent text; the backfill yields nothing for a marked run or for "Agent a (Port 8084) is not responding.", and yields an unmarked run. **Step 6:** Run, see FAIL. **Step 7:** Implement. **Step 8:** `TESTS/run.sh compute contract tooling`, `npm run lint`. Request commit approval.

---

### Task 2c: Every MLX agent gets its own prompt

Added 2026-11-22 at the user's request.

**Cause:** `stream_mlx` (`agent_stream_mlx.h`) and `call_agent_once` (`agent_client_http.cpp`) replace the caller's prompt with `mlx_sessions()` history whenever the session has any. `/api/architect/stream` seeds that history with the plain user prompt, so an MLX agent never sees recalled text, a previous stage's output or the follow-up continuation, and concurrent agents read each other's answers. vLLM agents in a mixed roster go through `stream_mlx` too.

**Files:**
- Modify: `agent_stream_mlx.h`, `agent_client_http.cpp`, and the MS-149 comments there and in `coordinator_routes_architect_stream.cpp`
- Test: `TESTS/contract/python/test_mlx_prompts.py`

**Rules:**
- Both callers always send system prompt + the prompt they were given; `mlx_sessions()` is never read to build a request. Each keeps the message shape it uses today when there is no history
- Follow-ups get their context the way llama agents do: from `session_build_continuation` in the prompt
- `mlx_sessions()` still records turns, so `/api/mlx` session listing and clearing are unchanged
- llama requests stay byte-identical
- Accepted by the user: a follow-up carries only the previous run, and a request that reuses `session_id` without `followup: true` gets no history. Pin both with a test

- [ ] **Step 1: Failing tests** against a fake MLX engine: with recall on, every MLX agent's request contains the recalled block and the user's prompt once; a second pipeline stage and a graph fan-in node receive the earlier output; two parallel agents never receive each other's answers; a follow-up in the same session contains the previous answer exactly once; a mixed MLX + vLLM roster behaves the same; synthesis is unchanged; the session listing still counts turns.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. **Step 4:** `TESTS/run.sh compute contract`, `npm run lint`. Request commit approval.

---

## Phase 2: stop loops on SHIP

### Task 3: Verdict parser and early stop

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/graph_verdict.h`
- Modify: `coordinator_routes_architect_stream_graph.cpp` (end of the round loop)
- Test: `TESTS/compute/cpp/test_graph_verdict.cpp`

**Interfaces (produces):**
- `enum class graph_verdict::Verdict { None, Ship, Rewrite }`
- `Verdict parse(const std::string& reply)`: trim whitespace and `*_"'` and backticks, uppercase; exactly `SHIP` or `REWRITE`, with optional trailing `.` or `!`. Anything else is `None`
- `bool should_stop(const std::map<std::string,std::string>& outputs, const std::set<std::string>& cycle_nodes)`: at least one `Ship` and no `Rewrite` among cycle nodes
- `std::set<std::string> cycle_nodes(succ, back_edges)`: nodes on a path from a back-edge's target to its source

- [ ] **Step 1: Failing tests**
```cpp
CHECK(parse(" **SHIP**.\n") == Verdict::Ship);
CHECK(parse("rewrite") == Verdict::Rewrite);
for (auto s : {"SHIP after fixing X", "SHIPPING this is a mistake", "Do not SHIP", ""})
    CHECK(parse(s) == Verdict::None);
CHECK(should_stop({{"critic","SHIP"},{"gen","text"}}, {"critic","gen"}));
CHECK(!should_stop({{"a","SHIP"},{"b","REWRITE"}}, {"a","b"}));
CHECK(!should_stop({{"outside","SHIP"}}, {"gen"}));
```
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. After each round except the last, `should_stop` logs `[graph] stopped after round N of M: SHIP`, emits `graph_stop` `{"round":N,"rounds":M}` (1-based), and breaks to synthesis. Skip it when cancelled.
- [ ] **Step 4:** Contract test: a 5-round generator/critic graph with a fake engine whose critic replies SHIP in round 2 makes exactly 2 generator calls; with plain prose, 5.
- [ ] **Step 5:** `TESTS/run.sh compute contract`. Request commit approval.

### Task 4: Same rule in critic_debate, and show it

**Files:**
- Modify: `COMPUTE/orchestration/modes/critic_debate.py:100`, `UI/src/api/streamApi.stream.js`, `UI/src/hooks/useSwarmSubmit.stream.js`, `LivePathways.jsx`
- Create: `COMPUTE/orchestration/modes/_helpers/verdict.py`
- Test: `TESTS/compute/python/test_verdict.py`, `TESTS/presentation/api/streamApi.test.js`

**Interfaces (produces):** `is_ship(reply: str) -> bool`; UI callback `onGraphStop({round, rounds})` sets `lastMeta.graphStop`.

- [ ] **Step 1: Failing tests:** `is_ship("SHIP")`, `is_ship("**Ship.**")` true; `is_ship("SHIPPING this is a mistake")`, `is_ship("SHIP after fixing X")` false. A `graph_stop` event shows "Accepted in round 2 of 5". (`startswith("SHIP")` accepts both false cases today.)
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. **Step 4:** `TESTS/run.sh compute presentation`, `npm run lint`, `/verify`. Request commit approval.

---

## Phase 3: record outcomes

### Task 5: Outcome endpoint

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/coordinator_routes_outcome.h`, `run_outcome.h`
- Modify: the file that calls `register_coordinator_routes_history_update`
- Test: `TESTS/compute/cpp/test_run_outcome.cpp`, `TESTS/contract/python/test_outcome_route.py`

**Interfaces (produces):**
- `PUT /api/history/:run_id/outcome`, body `{"verdict":"up"|"down"|null,"source":"user"|"test","note"?: string <= 500}`; `null` clears. 200 `{ok, run_id, outcome, previous}`; 400 names the field; 404 unknown run
- History field `_outcome: {verdict, source, note, at}` (`at` = epoch ms). `_` keys are already bookkeeping, so it never reaches agent context
- `run_outcome::check(const json& body) -> std::string` (empty = valid)

- [ ] **Step 1: Failing tests:** valid up, down and null bodies return `""`; `"maybe"`, a missing `verdict`, `source:"bot"` and a 501-char note each return a message naming the field. Contract: up then down then up leaves `"up"`, with `previous` `null`, `"up"`, `"down"`; it survives a coordinator restart; unknown id gives 404; `PUT /api/history/:run_id` (text edit) still works and keeps `_outcome`.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement under `history_mutex` and `coordinator_save_history`, as `coordinator_routes_history_update.h` does. **Step 4:** `TESTS/run.sh compute contract`. Request commit approval.

### Task 6: Thumbs in the transcript

**Files:**
- Create: `UI/src/api/outcomesApi.js`, `UI/src/layouts/coordinator/ReplyOutcome.jsx`
- Modify: `UI/src/api/client.js`, `apiTypes.js`, `WorkspaceMessages.jsx`, `Workspace.jsx` (`switchSession` carries `outcome: e._outcome?.verdict`), coordinator stylesheet
- Test: `TESTS/presentation/layouts/ReplyOutcome.test.jsx`

**Interfaces (produces):** `setRunOutcome(runId, verdict) -> Promise<{outcome, previous}>` (throws on non-2xx, logged); `<ReplyOutcome runId verdict onChange />`.

- [ ] **Step 1: Failing tests:** nothing renders without `runId`; click sends `up` and disables both buttons while pending; clicking the active one sends `null`; a failed save restores the previous state and shows a `role="alert"`; buttons have `aria-pressed`.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. **Step 4:** `TESTS/run.sh presentation`, `npm run lint`, `/verify` (vote, reload, vote still shown). Request commit approval.

---

## Phase 4: lessons

### Task 7: Lesson store and sidecar routes

**Files:**
- Create: `DATA/migrations/rag/003_lessons.sql`, `COMPUTE/orchestration/rag/lessons_store.py`, `COMPUTE/orchestration/rag/lessons_service.py`
- Modify: `COMPUTE/orchestration/rag/service.py` (`make_app` registers the routes)
- Test: `TESTS/compute/python/test_lessons_service.py`, `TESTS/contract/python/test_lessons_pg.py`

**Interfaces (produces):**
```sql
CREATE TABLE IF NOT EXISTS lessons (
  run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, mode TEXT NOT NULL,
  prompt TEXT NOT NULL, lesson TEXT NOT NULL, embedding vector(768) NOT NULL,
  ups INT NOT NULL DEFAULT 0, downs INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS lessons_embedding_hnsw ON lessons USING hnsw (embedding vector_cosine_ops);
```
- `POST /lessons {run_id, session_id, mode, prompt, lesson}` upserts; embeds the **prompt**, so similar prompts match. `lesson` is 1 to 600 chars
- `POST /lessons/search {query, k=3, max_distance}` -> `{lessons:[{run_id, lesson, distance}]}`, excluding `downs - ups >= 2`
- `POST /lessons/credit {run_ids, ups, downs}` with deltas in -1..1; `GET /lessons?limit&offset`; `DELETE /lessons/{run_id}`
- `LessonsStore(store: PgVectorStore)` injected, using the store's pool

- [ ] **Step 1: Failing tests:** blank or 601-char lesson gives 400 naming the field; the same `run_id` twice leaves one row; 2 net downs disappear from search but stay in `GET`; `/retrieve` never returns a lesson; a database failure gives 500 and is logged.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. **Step 4:** `TESTS/run.sh compute contract` against a throwaway database (`TESTS/_live_guard.py` must block the live one); apply migrations twice without error. Request commit approval.

### Task 8: Recall lessons into runs

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/lesson_recall.{h,cpp}`
- Modify: `coordinator_routes_dispatch_prepare.{h,cpp}`, `coordinator_routes_architect_stream.cpp`, stream parse fields, `coordinator_run_record.h` (fills `_meta.lessons`), `orchestrate/request_check.py`, `orchestrate/service_orchestrate.py`, `UI/src/api/sseStreamReader.js`, `useMemoryPrefs.js`, `MemoryControl.jsx`
- Test: `TESTS/compute/cpp/test_lesson_recall.cpp`, `TESTS/compute/python/test_orchestrate_lessons.py`

**Interfaces (produces):**
- Request field `use_lessons` (bool, default false) on every dispatch route; UI `prefs.lessons` (default false)
- `struct lesson_recall::Result { std::string block; std::vector<std::string> run_ids; std::string reason; }`, `Result recall(const std::string& query)`, 2 s timeout, empty on failure with `reason` set and logged
- `std::string render(const std::vector<Lesson>&, size_t max_chars = 1200)`: heading "Lessons from earlier accepted runs. Use only if relevant:"
- History `_meta.lessons: [run_id]`; existing SSE `rag` event gains `lessons: [run_id]`

- [ ] **Step 1: Failing tests:** `render` caps at 1200 chars, dropping whole lessons; no lessons gives `""`; sidecar down gives an empty block and a non-empty `reason`; `use_lessons:false` makes no HTTP call; the final prompt ends with the user's full prompt.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. Set `max_distance` from a measurement like Task 2 Step 4. **Step 4:** `TESTS/run.sh compute presentation contract`. Request commit approval.

### Task 9: Write lessons and credit them

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/coordinator_routes_lessons.{h,cpp}`, `lesson_prompt.h`, `UI/src/api/lessonsApi.js`
- Modify: `coordinator_routes_outcome.h` (credit, delete), `ReplyOutcome.jsx`
- Test: `TESTS/compute/cpp/test_lesson_prompt.cpp`, `TESTS/contract/python/test_lesson_loop.py`, `ReplyOutcome.test.jsx`

**Interfaces (produces):**
- `POST /api/lessons/:run_id` -> 200 `{lesson, agent}`; 404 unknown run; 409 unless `_outcome.verdict` is `up`; 503 when no live agent can write it; 502 when the sidecar fails
- `std::string lesson_prompt::build(prompt, final_answer, size_t max_chars = 4000)`, with this instruction: "Write one lesson, at most 3 sentences, that would help answer a similar request. State the approach that worked. Do not repeat the answer. If nothing is reusable, reply NONE."
- `std::optional<std::string> lesson_prompt::clean(reply)`: trims, caps at 600 chars on a sentence end; `NONE` or blank gives nothing, and the route answers 200 `{lesson:null}`
- `std::pair<int,int> lesson_credit(previous, current)`: up/down deltas

- [ ] **Step 1: Failing tests:** `lesson_credit(null,"up") == {1,0}`, `("up","down") == {-1,1}`, `("up","up") == {0,0}`, `("down",null) == {0,-1}`. `clean("NONE")` is empty. Contract: up stores a lesson; a similar prompt with `use_lessons` receives it; two downvoted runs that used it stop its recall; changing the source run to down deletes its lesson; 409 without an up vote. UI: after up with Lessons on, shows "Saving lesson…", then "Lesson saved", "Nothing reusable", or an alert.
- [ ] **Step 2:** Run, see FAIL. **Step 3:** Implement. Agent choice follows D4; call `call_agent` with no mutex held. A credit failure is logged and the vote still succeeds. **Step 4:** Full `TESTS/run.sh`, `npm run lint`, `/architecture-audit`, `/verify`. Request commit approval.

### Task 10: Check that it helps

- [ ] Run 20 fixed prompts with a checkable answer, Lessons off, then on after upvoting the correct runs. Use fresh sessions and identical seeds and temperatures. Report pass counts and tokens for both. Keep Lessons off by default unless the results improve.
- [ ] Update `COMPUTE/cpp/CLAUDE.md` and the RAG section of `CLAUDE.md` with the routes, defaults and retire rule.

---

## Phase 4 revision (2026-11-24; D7 to D12 agreed by the user)

Where this differs from Tasks 7 to 10 above, this wins. It comes from the final Phase 3 review. Phase 4 branches from `main-1` after the history save-failure fix merges.

### Decisions

| # | Decision | Choice |
|---|---|---|
| D7 | Credit | A row per (lesson, run that used it) replaces the ups/downs counters. Setting the same vote twice changes nothing, and a failed write can be repeated. |
| D8 | What may become a lesson | Not: runs with Save answers off, stopped runs, follow-ups, bare verdicts. The route answers 409 with the reason. |
| D9 | Clearing an upvote, or editing the answer | Both delete that run's lesson. The vote stays after an edit; clearing and voting up again writes a new one. |
| D10 | User vote against test vote | The user's wins. A test verdict never replaces or clears a user's (409). |
| D11 | Seeing and deleting lessons | A small list in the UI with Delete. |
| D12 | Task 10's check | Temperature 0 instead of seeds if no route forwards a seed (verify first). The 20 prompts are agreed with the user before running. |

### Task 6b: Run records lessons need (new, first)

**Files:** modify `coordinator_run_record.h`, `coordinator_routes_architect_persist.cpp`, `coordinator_routes_dispatch_*`, MLX stream, `coordinator_routes_misc.cpp`, `useOrchestrateStream.js`. Test: `TESTS/compute/cpp/test_run_record.cpp`, `TESTS/contract/python/test_run_followup_mark.py`.

- History entries of follow-up runs carry `_followup: true` (absent = not). A prompt sent in a forked session counts as one.
- `POST /api/history/entry` with an empty `session_id` creates one, returns it as `session_id`, and the UI keeps it on that run only, so Prompt History can reopen the run and change its vote. It must not turn the next prompt into a follow-up of it.
- [ ] Tests: a streamed, an MLX and a non-stream follow-up are marked; a first prompt is not; a Python run is listed in Prompt History after reload and its vote can be cleared; no `_` key reaches agent context.

### Task 7 changes

- Drop `ups`, `downs` and `/lessons/credit`. Add to `003_lessons.sql`:
```sql
CREATE TABLE IF NOT EXISTS lesson_votes (
  lesson_run_id TEXT NOT NULL REFERENCES lessons(run_id) ON DELETE CASCADE,
  voter_run_id TEXT NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('up','down')),
  PRIMARY KEY (lesson_run_id, voter_run_id));
```
- `PUT /lessons/votes {voter_run_id, lesson_run_ids, verdict|null}`: upserts; null deletes; unknown lesson ids are skipped and returned. A run never votes on its own lesson.
- Search excludes lessons with `downs - ups >= 2`, counted from `lesson_votes`.
- NUL is removed from `prompt` and `lesson`; `session_id` may be empty. Prompt length is bounded before embedding.
- [ ] Tests added: the same vote twice counts once; up, down, up ends as one up; deleting a lesson deletes its votes; NUL in a prompt stores.

### Task 8 changes

- `_meta` is absent on streamed runs: create it with `lessons` only. Absent or null `_meta.lessons` means none.
- Lesson text is rendered as quoted reference text below the existing recall heading rules, never as instructions, and is not saved as part of the run's answer.

### Task 9 changes

- Order: check under `history_mutex`, release it, call the agent, write the lesson, then re-read the verdict, the text and the mark under the mutex. If the run is no longer an eligible upvote, or its text changed, delete the lesson and answer 409. One write per run at a time (409 while busy).
- Answer text: `_final`, else `entry_agent_outputs`; never `_shown`. Empty or a bare verdict gives 409.
- Votes to lessons (`PUT /lessons/votes`) and lesson deletes run off the request after the vote is saved, outside `history_mutex`, so a slow sidecar cannot reach the 15 s vote timeout. At start the coordinator re-sends votes whose run lists lessons, so a lost one is repaired.
- The same deletes run on clear, on down, and on a text edit.
- The sidecar being down leaves the vote saved and logs one error.
- [ ] Tests added: clear during a slow lesson write leaves no lesson; edit during it leaves none; a follow-up, a stopped run and an opted-out run are refused and nothing reaches the sidecar; a killed coordinator after the vote is repaired on restart; a test verdict does not replace a user's.

### Task 9b: Lessons list

`LessonsPanel.jsx` through `lessonsApi.js` and the coordinator (`GET /api/lessons`, `DELETE /api/lessons/:run_id`): list, delete, loading, error and empty states.

### Order and review

6b, 7, 8, 9, 9b, 10; one PR for 6b, one for 7 to 9b, a report for 10. Same process as before: a fresh implementer and reviewer per task, a live check, then a commit approval each time.
