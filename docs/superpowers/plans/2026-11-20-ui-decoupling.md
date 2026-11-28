# UI Decoupling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The presentation layer stops re-implementing compute decisions (backend/model rules, memory risk, auto-tune); the proxy decides and returns the answer, the UI renders it.

**Architecture:** `POST /api/configure/plan` already runs the real port grouping, memory budget and diff without spawning anything. It grows into the single preview oracle: it also returns per-agent `problems` and a `budget` block, and `/api/configure` enforces the same problems. Auto-tune becomes a proxy endpoint built on the same budget. The UI calls these through `api/client.js` and deletes its JS copies.

**Tech Stack:** C++17 proxy (cpp-httplib, nlohmann/json), React UI (Vite, oxlint), local tests in `TESTS/` (C++ runner, vitest, pytest contract suite).

**Spec:** this conversation (2026-11-20): "the presentation layer is supposed to not be tightly coupled to anything". Evidence: 20 UI files carry engine knowledge; risk, auto-tune and backend/model rules exist in JS and again in the proxy, and the two disagreed live (UI 31.5 GB vs proxy 8.9 GB weights + 1.6 GB KV of a 28.1 GB pool).

**Status: done** (2026-11-27). On `main-1` at `39384bf`, the squash of PR #229. Phases 1–3 were already on `main-1`. The full suite passed on this tree. The two items under "Out of scope" are still open.

## Global Constraints

- One PR per phase, branch off `main-1`; each phase ships working software on its own.
- Files 250–300 LOC max; no silent failures: every error path logs (`std::cerr` / `console.error`).
- UI calls the backend only via `UI/src/api/client.js`; wrappers use `send()` and guards in `api/apiTypes.js`.
- Tests live only in `TESTS/` (gitignored); never commit or `git add -f` one.
- No Claude attribution in commits or PR bodies.
- Before each commit: `npm run lint` clean and `conda run -n vllm-env bash TESTS/run.sh` green.
- No WebSockets, no new ports: everything stays HTTP/SSE through the proxy on :3002.
- Before finishing each phase run `/architecture-audit`.

## Review Focus

1. **Preview latency while editing.** `proxy_configure_compute_diff` probes each port with 1 s timeouts; a stopped engine makes every preview slow. Expect the editor to stay responsive: Task 5's hook debounces 300 ms and drops stale answers; Task 2 adds a contract test that a plan for a roster on dead ports answers in under 3 s.
2. **Proxy down.** With no proxy, panels must show "proxy offline", never a stale LOW band or a silently enabled Launch. Task 5 test: `previewConfigure` rejects → hook returns `{error}` and Launch stays disabled.
3. **Budget refusal (422).** A roster whose weights exceed the pool is refused today with only `{error}`. Expect the UI still to show the numbers (HIGH band, per-group GB). Task 4 returns `budget` in the 422 body; Task 5 renders it.
4. **Bare catalogue names.** A model like `Phi-4-mini` (no `/`) cannot be judged; expect no problem reported, as today. Pinned in Task 1's test.
5. **Stale `engine` field.** UI Launch can leave `engine` stale; the backend is `backend`, else `engine`, else `llama`. Pinned in Task 1's test (`backend:"llama", engine:"mlx"` + `.gguf` → no problem).

---

## Phase 1 — Backend/model rule lives in the proxy (PR 1)

Landed: PR #212, merge `67bb840`.

### Task 1: Pure backend/model check

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/backend_model_check.h` (header-only, no I/O)
- Test: `TESTS/compute/cpp/test_backend_model_check.cpp`

**Interfaces:**
- Produces: `namespace backend_model_check { std::string effective_backend(const nlohmann::json& agent); std::string problem(const std::string& backend, const std::string& model); nlohmann::json roster_problems(const nlohmann::json& agents); }`
  - `effective_backend`: `backend`, else `engine`, else `"llama"`.
  - `problem`: `""` unless `model` contains `/`; `mlx`/`vllm` + `.gguf` (case-insensitive) → `"MLX loads a model directory, not a .gguf file."` / `"vLLM loads a model directory, not a .gguf file."`; `llama` + not `.gguf` → `"llama.cpp loads a .gguf file, not a model directory."`
  - `roster_problems`: array of `{"agent": <name>, "field": "model", "message": <problem>}`, one per failing agent, roster order.

- [x] **Step 1: Write the failing test** — `// SOURCES:` none. CHECKs: the three messages above; `problem("mlx","Phi-4-mini")==""`; `problem("llama","/m/x.GGUF")==""`; `effective_backend({{"backend","llama"},{"engine","mlx"}})=="llama"`; `effective_backend({})=="llama"`; `roster_problems` on 3 agents (one mlx+gguf) returns exactly one entry with `agent`, `field`, `message`.
- [x] **Step 2:** `bash TESTS/compute/cpp/one.sh test_backend_model_check` → BUILD FAILED (header missing).
- [x] **Step 3:** Implement the header.
- [x] **Step 4:** Same command → `test_backend_model_check: N passed, 0 failed`.

### Task 2: Plan reports problems, configure enforces them

**Files:**
- Modify: `COMPUTE/cpp/yyyyy/cpp_core/src/proxy_configure_plan.cpp` (add `problems` to the 200 body)
- Modify: `COMPUTE/cpp/yyyyy/cpp_core/src/proxy_configure.cpp` (refuse before any kill/spawn)
- Test: `TESTS/contract/python/test_configure_problems.py` (uses `_stack.py` like `test_ui_answer_shapes.py`)

**Interfaces:**
- Consumes: `backend_model_check::roster_problems`.
- Produces: plan body `{"status":"plan","servers":[…],"stop":[…],"problems":[…]}` (`problems` always present, `[]` when clean). `/api/configure` with problems → HTTP 422 `{"error": "<agent>: <message>; …", "problems": […]}`, logged `[Configure] refused: …`, nothing killed or spawned.

- [x] **Step 1: Write the failing tests** — `test_plan_lists_problems`: roster with `foreman` `backend:"mlx"`, model `/m/x.gguf` → 200, `problems == [{"agent":"foreman","field":"model","message":"MLX loads a model directory, not a .gguf file."}]`. `test_configure_refuses_problems`: same roster to `/api/configure` → 422, `problems` equal, and `/api/configure/status` unchanged. `test_plan_on_dead_ports_is_fast`: clean roster on ports 13990–13992 → answers in < 3 s.
- [x] **Step 2:** `conda run -n vllm-env python -m pytest -q TESTS/contract/python/test_configure_problems.py` → FAIL (`problems` key missing).
- [x] **Step 3:** In `proxy_configure_plan`, compute `roster_problems(agents)` after `check_and_normalize`, include it in the 200 body. In `proxy_configure`, call it at the same point and return 422 before `compute_diff`.
- [x] **Step 4:** Same command → 3 passed; full `TESTS/run.sh` green.

### Task 3: UI renders the proxy's problems; JS rule deleted

**Files:**
- Modify: `UI/src/api/apiTypes.js` (`isConfigurePlan` accepts optional `problems` array of `{agent, field, message}` strings)
- Modify: `UI/src/layouts/coordinator/EditAgentModal.jsx`, `ConfigureAgents.jsx`, `useCoordinatorWiring.js` (read problems from the preview — Task 5's hook in phase 2; in phase 1 from `planConfigure(agents)` called on Save/Launch)
- Modify: `UI/src/layouts/coordinator/backendModelCheck.js` → keep only display helpers `modelsForBackend` and `backendFixHint` (filter `/api/models` by its `backend` tag); delete `modelBackendProblem`, `rosterBackendProblems`, `groupBackendProblems`, `isGguf`
- Modify: `TESTS/presentation/fakes/stack.js` (plan answers carry `problems`)
- Test: `TESTS/presentation/backendModelCheck.test.js`, `EditAgentModal.test.jsx`, `useCoordinatorWiring.test.jsx`, `BackendMismatchNotice.test.jsx` (rewrite to script plan answers instead of JS rules)

**Interfaces:**
- Consumes: `planConfigure(agents) -> Promise<{servers, stop, problems}>` from `api/client.js`.
- Produces: `BackendMismatchNotice` props unchanged (`problems: {agent, message}[]`), so its markup does not move.

- [x] **Step 1:** Rewrite the four tests: fake plan returns one `problems` entry → modal shows its `message` and disables Save; Launch shows the notice and posts nothing to `/api/configure`; fake plan with `problems: []` → no notice. Plus `isConfigurePlan` rejects `problems: [{agent: 1}]`.
- [x] **Step 2:** `npx vitest run --project presentation TESTS/presentation` → the rewritten tests FAIL.
- [x] **Step 3:** Wire problems from `planConfigure`; delete the JS rule functions; `grep -rn "\.gguf" UI/src` returns no decision logic (labels only).
- [x] **Step 4:** vitest green, `npm run lint` clean, `python3 TESTS/contract/python/test_ui_answer_shapes.py` path via `TESTS/run.sh contract` green (fake and real plan shapes match).
- [x] **Step 5: Commit + PR** — branch `refactor/ui-backend-check-server`; commit only `COMPUTE/…/backend_model_check.h`, the two proxy files and the `UI/src` files; message "Move the backend/model check to the proxy". Live check per the `verify` skill: in the Configure page switch the engine to MLX, confirm the refusal text comes from the proxy (network tab: `/api/configure/plan` → `problems`).

---

## Phase 2 — Memory risk comes from the proxy's budget (PR 2)

Landed: PR #213, merge `f48350a`.

### Task 4: Plan returns a `budget` block

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/memory_budget_report.h` (pure: `memory_budget::Plan` + groups → JSON)
- Modify: `COMPUTE/cpp/yyyyy/cpp_core/src/proxy_memory_budget_apply.{h,cpp}` (expose the last computed `Plan` and pool inputs for a `log=false` call, e.g. `memory_budget::Plan proxy_plan_memory_budget(std::map<int, PortGroup>&)` returning the plan it applied)
- Modify: `COMPUTE/cpp/yyyyy/cpp_core/src/proxy_configure_plan.cpp` (add `budget` to 200 and 422 bodies)
- Test: `TESTS/compute/cpp/test_memory_budget_report.cpp`, extend `TESTS/contract/python/test_configure_problems.py`

**Interfaces:**
- Produces: `nlohmann::json memory_budget::report(const Plan&, const std::map<std::string, Pool>&, const std::vector<Group>&)` →
  `{"band":"low"|"medium"|"high","host_known":bool,"tight_pool":"vram"|"ram","projected_gb":double,"budget_gb":double,"pools":{<name>:{"usable_gb","weights_gb","kv_gb"}},"groups":[{"port","pool","weights_gb","kv_gb","ctx","requested_ctx","shrunk","note"}]}`.
  Band on the tightest known pool: `projected = weights + kv + reserved`, `ratio = projected / usable`; `high` if > 0.92, `medium` if > 0.78, else `low` (the UI's `RAM_BLOCK_RATIO` / `RAM_WARN_RATIO`). No known pool → `host_known:false`, band `low`.

- [x] **Step 1:** C++ test: pools vram usable 28.1 GB; groups summing 8.9 GB weights + 1.6 GB KV → band `low`, `projected_gb` 10.5 (±0.05); 22 GB + 2 GB → `medium`; 26.5 GB → `high`; unknown pools → `host_known` false. Contract test: plan for the stock roster carries `budget.band` in {low, medium, high} and one `groups` entry per server port.
- [x] **Step 2:** Run both → FAIL.
- [x] **Step 3:** Implement `report`; keep `proxy_memory_budget_apply.cpp` under 300 LOC (split the new accessor into `proxy_memory_budget_plan.cpp` if needed, adding it to `ccc_scripts/yyyyy/native-sources.list`).
- [x] **Step 4:** Both green; full suite green.

### Task 5: UI preview hook and panels render `budget`

**Files:**
- Modify: `UI/src/api/apiTypes.js` (`isConfigureBudget`), `UI/src/api/configureApi.js` (rename nothing; `planConfigure` returns the `budget` from 200 and, on 422, throws an `Error` with `.budget` attached)
- Create: `UI/src/layouts/coordinator/useConfigurePreview.js` — `useConfigurePreview(agents) -> {preview: {servers, stop, problems, budget} | null, error: string | null, loading: boolean}`; debounce 300 ms; ignore answers older than the latest request
- Modify: `UI/src/layouts/coordinator/useWizardRisk.js` (return the preview's `budget` instead of `computeRiskEstimate`), `RiskAdvisor.jsx`, `CoordinatorMemoryPanel.jsx` (render `budget` fields: band label/hint, per-group rows)
- Delete estimate code: `components/SwarmConfig.risk.js` (`computeRiskEstimate`, `getRiskBand`), `components/SwarmConfig.risk.helpers.js` (`kvGbPer1kTokens`, `scoreGroups`, `modelWeightRam`, `mlxModelRam`, `SERVER_*_GB`), `utils/memoryPressure.js` (`estimateDeployedRamGb`, `RAM_PER_EXTRA_AGENT_GB`). Keep live-reading display (`maxKvUsage`, `utils/mlxPressure.js` decay).
- Modify: `TESTS/presentation/fakes/stack.js` (plan answers carry `budget`)
- Test: `TESTS/presentation/useConfigurePreview.test.jsx`, rewrite `RiskAdvisor` / memory-panel tests

**Interfaces:**
- Consumes: `planConfigure(agents)`; Task 4's `budget` shape.
- Produces: `useConfigurePreview` (Phase 1's modal/Launch problems switch to it here).

- [x] **Step 1:** Tests: two edits within 300 ms → one request; a slow first answer arriving after the second is ignored; proxy unreachable → `{error:"Cannot reach the proxy…", preview:null}` and Launch disabled; 422 with `budget` → panel shows `HIGH` and the group rows; `band:"medium"` → `MEDIUM` label and hint.
- [x] **Step 2:** vitest → FAIL.
- [x] **Step 3:** Implement; `grep -rn "computeRiskEstimate\|kvGbPer1kTokens\|RAM_WARN_RATIO" UI/src` → no hits.
- [x] **Step 4:** vitest, lint, contract suite green.
- [x] **Step 5: Commit + PR** — branch `refactor/ui-risk-from-proxy`; "Show the proxy's memory budget instead of a UI estimate". Live check: Configure page band and GB match the proxy's `[Budget]` log lines for the same roster.

---

## Phase 3 — Auto-tune runs in the proxy (PR 3)

Landed: `7d7e004`, included in PR #213.

### Task 6: Pure auto-tune on the memory budget

**Files:**
- Create: `COMPUTE/cpp/yyyyy/cpp_core/src/proxy_autotune.{h,cpp}` (pure; no I/O), add to `native-sources.list`
- Test: `TESTS/compute/cpp/test_proxy_autotune.cpp`

**Interfaces:**
- Consumes: `memory_budget::plan_memory_budget` and Task 4's `report` as the oracle; scanned models `{name, path, backend, size_bytes}` (same data as `GET /api/models`).
- Produces: `nlohmann::json autotune::propose(const nlohmann::json& agents, const nlohmann::json& models, const std::map<std::string, memory_budget::Pool>& pools, const std::string& mode)` with `mode` `"fit"` or `"fill"` →
  `{"tuned": {<agent>: {"context"?: int, "model"?: string}}, "landing_gb": double, "band": string, "reason": string}`.
  `fit`: lower contexts first (never below 1024, round down to 256, skip `context_pinned` agents), then swap a group to the next smaller model of the same backend (skip embedding models: same regex as `coordinatorAutotuneModels.js` `EMBEDDING_MODEL_RE`) until band ≤ `medium` threshold (0.78). `fill`: give agents with no context the largest context that keeps the band `low`. `reason` is `""` or one of `"already within budget"`, `"no smaller model"`, `"no agents left in the plan"`, `"map not in yet"` (the UI's existing strings).

- [x] **Step 1:** Tests port the cases in `TESTS/presentation/coordinatorAutotune*.test.js` to C++ (same rosters, same expected `tuned` maps), plus: pinned agent untouched; already-low roster → `reason` "already within budget" and empty `tuned`; only-embedding smaller models → "no smaller model".
- [x] **Step 2:** `one.sh test_proxy_autotune` → FAIL.
- [x] **Step 3:** Implement (split context pass and model pass into two functions to stay under 300 LOC).
- [x] **Step 4:** Green.

### Task 7: Endpoint and UI switch

**Files:**
- Create: route `POST /api/configure/autotune` (body `{"agents": […], "mode": "fit"|"fill"}`) next to the plan route; 400 on bad body; uses the live model scan and host pools
- Modify: `UI/src/api/configureApi.js` + `client.js` export `autotuneRoster(agents, mode)`; `apiTypes.js` `isAutotunePlan`
- Modify: `UI/src/layouts/coordinator/useAutotune.js` (call the endpoint; keep `applyAutotune` as "apply `tuned` to the draft")
- Delete: `coordinatorAutotune.js`, `coordinatorAutotuneModels.js`, `coordinatorAutotuneKeys.js` (keep only what `useAutotune` needs to detect a stale plan: a signature of the draft it was requested for)
- Modify: `TESTS/presentation/fakes/stack.js`; Test: rewrite `useAutotune` tests; contract test `test_autotune_endpoint.py` (stock roster → 200 with `tuned` object and `band`)

- [x] **Step 1–4:** failing tests → implement → green (as in Tasks 2 and 5).
- [x] **Step 5: Commit + PR** — branch `refactor/autotune-in-proxy`; "Run auto-tune in the proxy". Live check: Auto-tune button proposes the same swap the old UI did for today's roster (qwen group → Phi-4-mini), with landing GB from the proxy.

---

## Phase 4 — One route family, one port in the UI (PR 4)

Landed: PR #229, squash `39384bf`. Live check on 2026-11-27: a Workspace prompt with foreman on the MLX 1B model called only `:3002/api/architect/stream` (no `/api/mlx`); `POST /api/session/clear` returned 200 `{"cleared":[]}`, an empty body returned `{"cleared_count":0}`, and a non-string `session_id` returned 400. The roster was restored to llama afterwards.

Why: the UI still picks a coordinator path by engine. `hooks/useSwarm.js:20` keeps a `swarm.backend` switch in `localStorage` (default `llama`; no control renders it any more — `switchBackend` has no caller outside the hooks), and `hooks/useSwarmSubmit.js:45` sends `mlx` to `/api/mlx/stream`, everything else to `/api/architect/stream`. The MLX route streams only the roster's `engine == "mlx"` agents and emits its own field names (`agent_id`, `text`, `agent_end`), which `dispatchMlxEvent` in `api/streamApi.stream.js` translates. `/api/architect/stream` already streams MLX agents (`agent_stream_mlx.h`, `has_mlx` session seeding in `coordinator_routes_architect_stream.cpp:207-214`). The UI also ships every stack port in `api/stackDefaults.gen.js` though it reads only `MATRIX_PROXY_PORT`.

Decision: `/api/architect/stream` is the one stream route for every engine; which agents run is decided by the roster and mode in COMPUTE, never by a UI switch. Behaviour change: a user with a stale `swarm.backend = "mlx"` in `localStorage` no longer gets an MLX-only run — they get the roster's run (the toggle has had no control since the coordinator layout became the only UI).

### Task 8: The general stream route serves MLX fully; engine-neutral session clear

**Files:**
- Modify: `COMPUTE/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream.cpp` (when the run has an MLX agent: the MLX route's pre-run memory guard and idle-model eviction — `coordinator_routes_mlx.cpp:133-150` — move into a shared helper both routes call, e.g. `mlx_prerun::guard(st) -> std::string error` in a new `mlx_prerun.h`; a non-empty error → 503 with that message, logged)
- Create: route `POST /api/session/clear` (body `{"session_id"?: string}`; same validation and answer shapes as `/api/mlx/session/clear`: `{"cleared":[id]|[]}` or `{"cleared_count":n}`); it clears the MLX session store and any other per-session engine state the coordinator keeps. `/api/mlx/session/clear` and `/api/mlx/stream` stay for curl/brewctl callers but log `deprecated: use /api/session/clear` / `/api/architect/stream` once per process.
- Modify: proxy forwarding (`proxy_routes_system.cpp:124` forwards `/api/mlx/stream`) — forward `/api/session/clear` the same way as the other coordinator routes.
- Test: `TESTS/compute/cpp/test_mlx_prerun.cpp` (guard ok → ""; guard below threshold → its error text); contract `TESTS/contract/python/test_engine_neutral_routes.py`: `POST /api/session/clear` with `{}` → 200 `cleared_count`; with `{"session_id": 1}` → 400; `POST /api/architect/stream` for a roster with one MLX agent on a dead port emits SSE with `agent`/`delta`/`agent_done` field names (or an `error` event naming the agent), never `agent_id`/`agent_end`.

**Interfaces:**
- Produces: `POST /api/session/clear` as above; `/api/architect/stream` event names unchanged (`token {agent, delta}`, `agent_done {agent}`, `selected`, `stage`, `synthesis_start {agent}`, `session`, `metrics`, `routing`, `rag`, `error {agent, error}`).

- [x] **Step 1:** failing C++ and contract tests. **Step 2:** run → FAIL. **Step 3:** implement; keep every file ≤ 300 LOC. **Step 4:** green; full `TESTS/run.sh` green.

### Task 9: UI drops the engine switch and the MLX route family

**Files:**
- Modify: `UI/src/hooks/useSwarmSubmit.js` (always `submitPromptStream`), `UI/src/hooks/useSwarm.js` and `useAppCoreState.js` (delete `backend`/`switchBackend` state; on load remove a stale `swarm.backend` key once, in try/catch with `console.error`)
- Modify: `UI/src/api/streamApi.stream.js` (delete `submitPromptStreamMlx`, `dispatchMlxEvent`), `UI/src/api/streamApi.js` + `swarmApi.js` + `client.js` (replace `clearMlxSession` with `clearSession(sessionId)` → `POST /api/session/clear` via `send()`), `UI/src/api/base.js` (delete `MLX_API_BASE`, `VITE_MLX_API_BASE`, the nginx comment)
- Modify: `ccc_scripts/check_layers.py` — presentation check fails on the string `/api/mlx` anywhere in `UI/src` (the lint guard the out-of-scope list asked for; one reliable pattern)
- Modify: `TESTS/presentation/fakes/*` and the stream/session tests that used the MLX path
- Test: `useSwarmSubmit` with any roster calls `/api/architect/stream`; `clearSession` posts `/api/session/clear`; a stale `swarm.backend` key is removed; a `check_layers` tooling test that a UI file containing `/api/mlx` fails

- [x] **Step 1–4:** failing tests → implement → green; `grep -rn "api/mlx\|MLX_API_BASE\|submitPromptStreamMlx" UI/src` → nothing.

### Task 10: The UI bundle carries only the ports it uses

**Files:**
- Modify: `ccc_scripts/gen_stack_defaults.py` — the UI copy `UI/src/api/stackDefaults.gen.js` gets only `MATRIX_PROXY_PORT` and `MATRIX_UI_PORT` (other generated copies unchanged); regenerate
- Test: `TESTS/tooling/` — the generated UI file exports exactly those two keys, values equal to `DATA/config/stack-defaults.json`

- [x] **Step 1–4:** failing test → implement + regenerate → green.
- [x] **Step 5: Commit + PR** — branch `refactor/ui-one-route-family` (stacked on Phase 3); "One stream route and one port in the UI". `/architecture-audit`. Live check: a prompt in the Workspace streams for a roster with an MLX agent through `/api/architect/stream`; session clear works; the browser's network log shows only `:3002/api/…` (no `/api/mlx`).

---

## Architecture audit (2026-11-27)

`npm run lint` passed: oxlint clean, and `check_layers.py` reports the presentation, compute and data layers separated, with no tests in git.

Hand scan, which the linter does not treat as imports:

- `UI/src` names `DATA/` only in comments (`stackDefaults.gen.js`, `stackPorts.js`, `configApi.js`, `PromptField.jsx`). No import of `COMPUTE/` or `DATA/`. `sessions.json` and `swarm-config.json` appear only in comments (`useBrewConfig.js`, `configApi.js`). The only `fetch` is in `UI/src/api/httpClient.js`.
- `COMPUTE/` has no import of `UI/`.
- `DATA/` has no import of `UI/` or `COMPUTE/`.

No violations.

## Out of scope (needs its own spec)

- **Removing `/api/mlx/*` from the coordinator.** Phase 4 leaves the routes (deprecated, logged) for curl and `brewctl` callers; delete them once nothing calls them.
- **A broader lint guard** against engine rules creeping back into `UI/src` (beyond Task 9's `/api/mlx` check): no reliable pattern yet; revisit after Phase 4 when the only remaining engine words should be labels.
