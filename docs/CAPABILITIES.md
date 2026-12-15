# CofiSwarm Capabilities Reference

Complete reference for everything the coordinator + UI can do beyond
"broadcast a prompt." Use the README for the quickstart; use this doc when
you need to know the exact endpoint, event, or knob.

---

## 1. Orchestration modes

The active mode determines how a single user prompt becomes one or more
agent calls. Switch with `POST /api/modes/active {mode}` or the **MODE**
header dropdown.

| Mode | Behaviour | Reducer? | Use when |
|---|---|---|---|
| `flat` | Broadcast in parallel to **every deployed agent** (ignores per-mode roster). | No (`final = null`) | Cross-reference different roles on the same question. |
| `pipeline` | Sequential chain. Each stage receives the previous stage's output. | Optional synthesizer; otherwise last stage is final. | Dependent steps: design → code → review. |
| `cascade` | Parallel broadcast (like flat) followed by a synthesizer reducer. Slow proposers are cut at `MATRIX_CASCADE_AGENT_DEADLINE_SECS` (default 90s) so the synthesizer always runs; an agent whose `read_timeout_secs` is raised above 120 gets that instead. | Required for non-null `final`. | Mixture-of-agents — best of parallel + a coherent answer. |
| `router` | Classifier picks ≤ `max_select` agents from the roster, only those run. | No (selected agents respond independently). | Save tokens when most agents aren't relevant. |

### Per-mode configuration

Each mode gets a config block under `coordinator.modes.<mode>` in the active
config file. Edit via `PUT /api/modes/<mode>/agents`:

```json
{
  "agents": ["architect", "programmer", "reviewer"],   // roster (order matters in pipeline)
  "synthesizer": "architect",                           // pipeline + cascade only
  "max_select": 3                                       // router only
}
```

Empty `agents` ⇒ mode falls back to the full deployed swarm (except **flat**:
flat mode **always** uses the full deployed swarm and ignores `agents` — use
pipeline/router/cascade rosters to limit participation).

The synthesizer agent does not double-execute as a chain stage — it's auto-
excluded from the parallel/sequential dispatch and runs once at the end with
all stage outputs.

### Response envelope (all modes)

Every `POST /api/architect` response is shaped as:

```json
{
  "mode": "pipeline",
  "agents": { "programmer": "...", "reviewer": "..." },
  "final": "optional combined text or null",
  "meta": { }
}
```

`Mode.run` in C++ (`COMPUTE/cpp/yyyyy/cpp_core/src/modes/mode.h`) defines this contract. Session continuation and follow-ups reuse the same envelope on each run.

### Per-mode config keys (`coordinator.modes.<mode>`)

| Key | Modes | Purpose |
|-----|-------|---------|
| `agents` | pipeline, router, cascade | Ordered roster; duplicates allowed **only for pipeline** (repeat stages). |
| `order` | pipeline | Explicit stage sequence (optional). String array; duplicates allowed (e.g. programmer twice). If omitted or empty, order is derived from roster, then `preset`, then defaults. Persisted via `PUT /api/modes/pipeline/agents`. |
| `preset` | pipeline | Named preset (`code-quality`, `debug-fix`, `docs-finalize`) when no explicit `order` / roster chain is used. |
| `stage_context_chars` | pipeline | Soft limit for passing prior stage text forward. |
| `synthesizer` | pipeline, cascade | Reducer agent name (optional). |
| `synthesis_policy` | cascade | Reducer instruction style (`summary`, `full-code`, etc.). |
| `variant_policy` | flat | Prompt shaping (`standard`, `distinct`, `code-alternatives`). |
| `max_select` | router | Max agents the classifier may choose. |
| `classifier_policy` | router | Hint text for the classifier (`code`, `debug`, `docs`, `ops`, …). |

The namespace `mode_module` in C++ (`COMPUTE/cpp/yyyyy/cpp_core/src/mode_module.h`) holds **shared helpers** (preset text, policy snippets). It is not the `Mode` struct — each mode still registers a `modes::register_mode({...})` entry.

### Stable `meta` fields (debugging / UI)

| Mode | Notable `meta` keys |
|------|---------------------|
| flat | `module`, `variant_policy`, `participants` |
| pipeline | `module`, `preset`, `order`, `stage_outputs`, `stage_compaction`, `errors`, synthesizer fields when used |
| cascade | `module`, `synthesis_policy`, `participants`, `synthesizer`, `errors`, `excluded` (agents skipped by synthesis due to failures) |
| router | `classifier`, `selected`, `classifier_policy`, … |
| all | `quality_pass` when the client sends `quality_pass: true` on a follow-up |

### Startup validation (`coordinator.modes` / `presets`)

On boot the coordinator checks the config and logs each problem as **`[config] …`**. A malformed type (for example `agents` not an array of strings, an invalid `max_select`) stops startup with `swarm config validation failed`. An unknown **key** under `coordinator.modes` (a name that does not match a registered mode) is only a warning; the file still loads.

- C++: `COMPUTE/cpp/yyyyy/cpp_core/src/config/coordinator_config_validate.cpp`

### Pipeline staging prompt

Each non-first stage receives:

```
Original user request:
<<<
{user_prompt}
>>>

Previous step ({prev_agent}) produced:
<<<
{prev_output}
>>>

Continue the pipeline.
```

The synthesizer (when configured) gets the original prompt plus all stage
outputs labelled by agent name and is asked to produce a single
consolidated answer.

### Router classifier prompt

Built dynamically each request:

```
Allowed agents: <comma-separated roster>

Current load: programmer 12%, reviewer 0%, tester 80%. Prefer less-loaded
agents when multiple fit the task.

User request:
{user_prompt}

Respond with the SELECTED line only.
```

The load percentages come from `pressure::snapshot_pressure` (KV cache for
llama, queue depth for MLX). The classifier is asked to emit exactly:
`SELECTED: agent1, agent2, ...`. Names outside the roster are filtered out.

---

## 2. Mode presets

Named bundles of `(mode, agents, synthesizer?, max_select?)`. Saved under
`coordinator.presets` in the config file; survive restart and (with
`MATRIX_SOURCE_CONFIG`) UI redeploy.

| Endpoint | Effect |
|---|---|
| `GET /api/presets` | List all presets. |
| `PUT /api/presets/<name>` body `{mode, agents?, synthesizer?, max_select?}` | Create or overwrite. |
| `DELETE /api/presets/<name>` | Remove. |
| `POST /api/presets/<name>/apply` | Copy bundle into `modes_config[mode]`, set that mode active. Unknown agents are dropped and reported in `unknown[]`. |

UI: none for these bundles. On Configure Agents, **Load graph… / 💾 Save… /
Save As… / Delete** manage saved graphs, which is a separate feature
(next section).

### Execution graphs

A graph drawn on Configure Agents runs as drawn. It is stored under
`/api/graphs`, not `/api/presets`.

- **DAG.** Nodes with no unmet dependency run in parallel, layer by layer.
  Each node receives its predecessors' outputs as context. An optional
  synthesizer reduces the last round.
- **Loops.** Back-edges are removed to leave a DAG, which is replayed up to
  `rounds` times; a back-edge reads the previous round's output. `rounds`
  defaults to 2 and applies only when the graph has a cycle (an acyclic graph
  runs once). The cap is 10; out-of-range values are clamped and logged. A SHIP
  from a node in every loop ends the rounds early (`graph_stop`); a REWRITE in
  any loop keeps them going.
- **Routing.** With `route: "select"` the `router` node classifies over its
  forward successors and only the ones it picks run, with whatever sits
  downstream of them. If it picks nothing usable, every successor runs and the
  `route` event says so (`fallback`, `reason`). Needs a router with a forward
  successor and an acyclic graph; `PUT /api/graphs` refuses anything else. If a
  cyclic graph with `select` still reaches the executor, it runs everything and
  says so in the `route` event. The `route` payload is also stored as the
  history entry's `_meta.route`. A stop during the classifier ends the run with
  no `route` event.
- **Named graphs are modes.** A user-named graph registers as its own mode.
  Built-in mode names and `pattern:<id>` auto-saves are never promoted. Edges
  saved on a built-in mode are ignored with a logged warning, and
  `PUT /api/modes/<m>/agents` rejects `edges` and `rounds` on `flat`,
  `pipeline`, `cascade` and `router` (HTTP 400). `GET /api/modes` reports
  `kind: builtin|graph` and `base_mode`. Every wizard pattern except Swarm
  launches as a `graph-<pattern>` mode, so the Router pattern runs as a DAG.
  Pick Swarm or clear the edges to run a built-in mode.
- **Streaming only.** The graph drives `/api/architect/stream`. The
  non-streaming `/api/architect` runs the graph's `base_mode` (default
  `cascade`) with that mode's own roster (the whole swarm when it has none),
  not the graph's nodes or edges.
- **Load.** K rounds is K× the fan-out. A layer is concurrent only when its
  nodes sit on distinct model servers.

| Endpoint | Effect |
|---|---|
| `GET /api/graphs` | List saved graphs (name, `base_mode`, node and edge counts). |
| `GET /api/graphs/<name>` | One graph; 404 if unknown. |
| `PUT /api/graphs/<name>` body `{base_mode?, nodes, edges, rounds?, route?, router?, max_select?}` | Create or overwrite. Malformed bodies are a 400 naming the problem; self-loop edges are dropped and logged. Nodes and edges are not checked against the live roster. |
| `DELETE /api/graphs/<name>` | Remove and unregister its mode. |

---

## 3. Live system-prompt editing

`PUT /api/agents/<name>/prompt {system_prompt}` updates the agent's prompt
in memory, rewrites both the active and source config files, and clears the
response cache (so old cached answers from the old prompt don't leak
through). Useful for tuning `foreman` — the single biggest lever on router
quality. An empty or whitespace-only prompt is refused with HTTP 400, so an
agent's role can't be wiped by accident.

UI: **✎ Edit → Role / Prompt** changes the system prompt at the next launch.

---

## 4. Streaming dispatch (SSE)

`POST /api/architect/stream {prompt, use_rag?, rag_top_k?, rag_min_score?, save_to_rag?, session_id?}` runs the same dispatch as
`/api/architect` but emits Server-Sent Events. The event taxonomy depends on
the active mode:

| Mode | Event sequence |
|---|---|
| all | … `metrics` `session` `done` (`session` comes after the run is recorded, just before `done`) |
| flat | `token*` `agent_done*` `metrics` `session` `done` |
| cascade | `token*` `agent_done*` `synthesis_start` `token*` `agent_done` `metrics` `session` `done` |
| pipeline | (`stage` `token*` `agent_done`)<sup>×N</sup> [`synthesis_start` `token*` `agent_done`] `metrics` `session` `done` |
| router | `selected` `token*` `agent_done*` `metrics` `session` `done` |
| graph | (`stage` `token*` `agent_done`)<sup>×N</sup> [`route`] [`graph_stop`] [`synthesis_start` `token*` `agent_done`] `metrics` `session` `done` |

Event payloads:

- `session` — `{session_id, run_id}` — fires once the run is recorded, after `metrics` and just before `done`, not before the first token. The UI uses it to wire follow-up prompts to the correct session.
- `token` — `{agent, delta}`
- `agent_done` — `{agent}`
- `stage` — `{step, total, agent}` (pipeline); a graph adds `layer` and `round`. In a routed graph `total` is lowered once the router has chosen, so a later `stage` can report a smaller `total` than the first.
- `route` — `{router, selected[], skipped[], fallback, reason?}` (graph with `route: "select"`)
- `graph_stop` — `{round, rounds}` (graph; SHIP ended the loops early)
- `selected` — `{classifier, agents[]}` (router only)
- `synthesis_start` — `{agent}` (pipeline + cascade)
- `metrics` — `{agent: {calls, total_ms, completion_tokens, ...}}` (final)
- `done` — `[DONE]`

The streaming dispatch honours both the per-mode roster filter and the
circuit breaker — tripped agents are silently excluded.

---

## 5. Resilience

### Circuit breaker

Per-agent failure tracker. Constants in `agent_health.cpp`:
`WINDOW_MS = 60000`, `THRESHOLD = 3`, `COOLDOWN_MS = 30000`. Three failures
within the window trip the breaker; the agent is excluded from dispatch
until cooldown elapses, then the breaker is half-open and the next call
re-probes (success closes, failure re-opens).

| Surface | Where |
|---|---|
| Per-run exclusion | `envelope.meta.excluded_unhealthy: ["name", ...]` |
| Snapshot endpoint | `GET /api/health/agents` |
| Coordinator log | `🔴 [health] <name> breaker TRIPPED (...)` / `🟢 [health] <name> breaker reset` |

### Retry-with-backoff

`agent_client.cpp` retries once (250 ms backoff) on transient HTTP failures:
5xx, empty 200 body, connect timeout, read timeout. 4xx never retries (it's
deterministic — wrong model, bad request). The breaker still counts the
final outcome.

### Skip-with-warning (pipeline)

A failed stage is recorded in `envelope.meta.errors[]` and pinned out of the
chain — the next stage receives the *previous good* output instead of the
error message. Without this, one timeout cascades garbage through the rest
of the pipeline.

```json
"meta": {
  "errors": [{"step": 2, "agent": "programmer",
              "detail": "[programmer error] context size exceeded"}]
}
```

### Synthesis safety (cascade)

Failed parallel agents are excluded from the synthesizer's input prompt and
recorded in `meta.errors[]`. The synthesizer never sees error markers.

---

## 6. Per-run metrics

Every dispatch envelope carries:

```json
"meta": {
  "wall_ms": 4231.7,
  "timings": {
    "architect":  {"calls": 1, "total_ms": 1820.4, "completion_tokens": 412},
    "programmer": {"calls": 1, "total_ms": 2104.2, "completion_tokens": 538}
  }
}
```

The streaming endpoint emits the same payload as a final `metrics` event
before `done`.

UI: none. The payload is available in the API response and the SSE stream.

Cache hits: `response_cache::lookup` short-circuits without recording, so a
fully-cached agent shows zero ms. Streaming token counts are word-counts
(SSE chunks don't carry `usage`); off by ~25–40% from a true tokenizer
count but fine for relative comparison.

---

## 7. Persistence

| What | Where | Lifetime |
|---|---|---|
| Per-mode rosters, presets | Active config (`--config <path>`, default `~/.matrix/run/matrix-active-config.json`) | Survives coordinator restart. |
| Per-mode rosters, presets (durable) | Source config (`MATRIX_SOURCE_CONFIG=<path>`, e.g. `swarm-config.json`) | Survives UI redeploy — `proxy_configure` reads `coordinator.modes` + `coordinator.presets` from source on each deploy. |
| Agent system prompts | Both active + source config on every `PUT /api/agents/<name>/prompt` | Immediate + durable when `MATRIX_SOURCE_CONFIG` is set. |
| Conversation sessions | `sessions.json` in the project root | Persists across restarts; **+ New Prompt** starts a new session. |
| Response cache | In-memory; off unless `coordinator.cache.enabled` (`ttl_secs`, `max_entries`) | Cleared on coordinator restart and by any agent prompt edit. |
| RAG index | pgvector `chunks` table (Docker container) | Persists across restarts; re-index with `brewctl rag index`. |

If `MATRIX_SOURCE_CONFIG` is unset, only the active config is written — fine for
manual launches but per-mode edits will vanish on the next UI redeploy.

---

## 8. Coordinator HTTP API

| Method · Path | Purpose |
|---|---|
| `GET  /api/health` | Liveness check. |
| `GET  /api/agents` | Active agent list. |
| `GET  /api/modes` · `GET /api/modes/active` · `POST /api/modes/active` | List / read / set active mode. |
| `GET  /api/modes/<name>/agents` · `PUT /api/modes/<name>/agents` | Per-mode roster + synthesizer + max_select. |
| `GET  /api/presets` · `PUT /api/presets/<name>` · `DELETE /api/presets/<name>` · `POST /api/presets/<name>/apply` | Preset CRUD + apply. |
| `GET  /api/graphs` · `GET/PUT/DELETE /api/graphs/<name>` | Saved execution graphs (see "Execution graphs"). A named graph registers as its own mode. |
| `PUT  /api/history/<run_id>/outcome {verdict: up\|down\|null, source: user\|test, note?}` | Vote on a run; `null` clears it. 400 names the field, 404 unknown run, 409 when a test verdict would replace or clear the user's. A down or cleared vote deletes the run's own lesson. See "Votes and lessons". |
| `POST /api/lessons/<run_id>` · `GET /api/lessons?limit=&offset=` · `DELETE /api/lessons/<run_id>` | Write the lesson of an upvoted run, list lessons, delete one. See "Votes and lessons". |
| `PUT  /api/agents/<name>/prompt {system_prompt}` | Live system-prompt edit; clears response cache; persists to active + source config. |
| `GET  /api/health/agents` | Per-agent circuit-breaker snapshot. |
| `GET  /api/pressure` | Per-port KV / queue pressure. |
| `POST /api/architect {prompt, temperature?, use_rag?, rag_top_k?, rag_min_score?, save_to_rag?, session_id?}` | Non-streaming dispatch → `{mode, agents, final, meta}`. A named `temperature` is copied onto every agent for that run. Omitted or null leaves each agent's own. |
| `POST /api/architect/stream {prompt, temperature?, use_rag?, rag_top_k?, rag_min_score?, save_to_rag?, session_id?}` | Streaming SSE dispatch. `temperature` must be a number from 0 to 2 when present; otherwise the body is refused. Omitted or null leaves each agent's own. History stores the named value, or 0.7 when the field was omitted. The last event before `done` is `session {session_id, run_id}`. |
| `POST /api/session/clear {session_id?}` | Clear the MLX session store. A string id clears that session; omitted or null clears all. |
| `POST /api/clear-cache` | Clear all KV slots and reset MLX session state. |

Coordinator port defaults to 8000; override with `MATRIX_COORDINATOR_PORT`.

### Votes and lessons

Both dispatch routes (`/api/architect`, `/api/architect/stream`) accept `use_lessons` (boolean, default false) to add matching lessons to the prompt. Not on `/api/mlx/*`. The RAG sidecar owns the store; the coordinator fronts it so the UI talks to one origin.

- `POST /api/lessons/<run_id>` writes the lesson of a run the user upvoted, else 409 with the reason (not upvoted by the user, follow-up or quality pass, stopped, Save answers off, not the first run of its session, no prompt or answer, bare verdict, made before lessons existed, a lesson already being written, or the run changed meanwhile). 404 unknown run. 503 when no live agent can write it (the writer is `coordinator.lessons.agent`, else the mode's synthesizer, else the first live agent that ran).
- `GET /api/lessons?limit=&offset=` lists lessons (limit ≥ 1, offset ≥ 0, else 400). `DELETE /api/lessons/<run_id>` returns `{deleted: bool}` and leaves the upvote.
- 504 means the store did not answer in time and the action may still land ("the lesson may still be saved"); 502 means the store answered with a failure.
- Votes and edits update the sidecar off the request, so a slow or down sidecar never delays the answer. On start the coordinator re-sends the votes of runs that have lessons.

---

## 9. Tests

```bash
# Tests are local-only: run these from a checkout that has TESTS/.
# One standalone suite per layer (data, compute, presentation, contract, tooling),
# each in its own process. Isolated from a running stack. Tests that need Postgres
# skip unless RAG_DSN names a throwaway database.
TESTS/run.sh                                              # every layer
TESTS/run.sh contract                                     # one layer
python3 -m pytest TESTS/contract -k breaker               # filter by name
python3 -m pytest TESTS/contract/python/coordinator/test_chaos.py  # one file
```

The coordinator harness (`TESTS/contract/python/coordinator/conftest.py`) starts mock
agents on isolated ports and runs the built coordinator (`build-cmake`, else `dist/bin`;
`MATRIX_TEST_COORDINATOR_BIN` overrides) on port 18000. No real models needed.

Coordinator files below are in `TESTS/contract/python/coordinator/`.

| File | Coverage |
|---|---|
| `test_modes.py` | Each mode's dispatch shape, roster overrides, synthesis, router classification + filtering. |
| `test_streaming.py` | SSE event taxonomy per mode (including `session` event), breaker × stream interaction. |
| `test_breaker.py` | 3-failure trip, cooldown, exclusion in `meta.excluded_unhealthy`. |
| `test_presets.py` | CRUD + apply + unknown-agent dropping. |
| `test_resilience.py` | Retry-on-transient, pipeline skip-with-warning, cascade filtering. |
| `test_metrics.py` | `meta.timings` populates, reset between dispatches, streaming `metrics` event. |
| `test_prompts.py` | Live prompt edit takes effect on next dispatch. |
| `test_kv_pressure.py` | KV / queue pressure endpoint and router load hint. |
| `test_chaos.py` | Fault injection for llama-server + MLX coordinator (timeouts, crashes, port conflicts). |
| `TESTS/tooling/python/test_build_swarm_config.py` | Config generation from `DATA/config/agents/*.json`. |
| `TESTS/compute/python/` | Python orchestration (modes, orchestrate service/backend/sidecar, RAG chunker/embedder/store/retrieve, lifecycle) over a fake data layer. |
| `TESTS/compute/cpp/` | C++ proxy and coordinator units against fake data headers. |
| `TESTS/contract/` | Seams: the C++ hash embedder matches the Python one byte for byte; fakes match the real data layer; the built proxy's answers match what the UI expects. |

---

## 10. Environment variables

| Var | Default | Effect |
|---|---|---|
| `MATRIX_COORDINATOR_PORT` | `8000` | Coordinator listen port. Tests use 18000. |
| `MATRIX_PROXY_PORT` | `3002` | Proxy listen port. |
| `MATRIX_UI_PORT` | `3000` | React dev server port. |
| `MATRIX_MLX_COORDINATOR_PORT` | *(removed)* | Decommissioned — MLX routes served by C++ coordinator at `:3002` (MS-144). |
| `MATRIX_ACTIVE_CONFIG` | `~/.matrix/run/matrix-active-config.json` | Where the proxy stages the deployed config. |
| `MATRIX_SOURCE_CONFIG` | (unset) | If set, coordinator mirrors per-mode + preset edits to this path so they survive UI redeploy. |
| `MATRIX_MODEL_DIR` | `/opt/cofiswarm-desktop/models` (every OS) | Root for model paths. Agent profiles under `DATA/config/agents/*.json` reference models via `${MATRIX_MODEL_DIR}/...`; the loader (`COMPUTE/orchestration/manager.py`) and `ccc_scripts/build_swarm_config.py` expand the variable at load time and fail loudly on unresolved `${VAR}`. Also scanned by the proxy for model discovery. |
| `MATRIX_LLAMA_SERVER` | (resolved from PATH) | Path to `llama-server` binary. Also probed by `COMPUTE/orchestration/memory_utils.py` before `PATH`, since the blessed Linux install lives at `$MATRIX_PREFIX/llama.cpp/build/bin/llama-server` and is never symlinked. |
| `MATRIX_DEFAULT_GPU_LAYERS` | (host-detected) | Default `--n-gpu-layers` for llama groups when an agent has no `gpu_layers` key. Unset, the proxy detects the host (`gpu_detect.h`): `99` on Apple Silicon (Metal) or when an NVIDIA/ROCm device is present, `0` on a CPU-only host. Set this when you have a GPU the device-node probe can't see (e.g. Vulkan on an iGPU). An explicit per-agent `gpu_layers` still wins over both. |
| `MATRIX_MLX_PYTHON` | (resolved) | Python interpreter that has `mlx_lm` installed. |
| `MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS` | `1400` | Approximate max prompt size for pipeline/cascade/stream **synthesis** (concatenated agent outputs). Lower if synthesizer uses a small `--ctx-size`; raise when you increase model context. |
| `RAG_DSN` | (unset) | PostgreSQL DSN for the pgvector RAG store. Overrides the compiled-in default. |

---

## 11. MLX native C++ coordinator (MS-130)

As of MS-130 (ship gate MS-146) the MLX inference path is served by the **native C++ coordinator** (`:8000`) alongside llama/vLLM agents. The Workspace reaches every engine, including MLX, through `POST /api/architect/stream` on the proxy (`:3002`). `POST /api/session/clear` clears an MLX session. The `/api/mlx/*` routes below remain on the coordinator.

> **MVP scope:** macOS Apple Silicon only. Linux production inference uses the llama.cpp / vLLM path unchanged. CUDA/CPU native support is deferred to epic MS-170.

Key behaviours:
- All `/api/mlx/*` routes handled by `coordinator_routes_mlx.cpp` (enabled by `-DMATRIX_MLX_NATIVE_COORD=1` at build time).
- Per-port `std::mutex` serialises HTTP calls to `mlx_lm.server` (single-threaded per instance).
- `MlxSessionStore` records each session's turns for the session listing (no request is built from them), evicting sessions idle for 300 s and, past 50 sessions, the least recently used one.
- Python orchestrate modes (`map_reduce`, `speculative`, `critic_debate`, `tree_of_thought`) continue via an in-process sidecar — they never use the native `/api/mlx/*` path.

**Routes (C++ native):**

| Route | Description |
|-------|-------------|
| `POST /api/mlx/submit` | Flat blocking dispatch; `{result, session_id}` |
| `POST /api/mlx/stream` | SSE stream; mode-aware (flat/pipeline/cascade) |
| `GET  /api/mlx/health` | Per-port health probe; `{ok, backends}` |
| `GET  /api/mlx/pressure` | Inflight counters + session snapshot |
| `GET  /api/mlx/agents` | MLX agent roster |
| `GET  /api/mlx/modes` | Available modes; `active` is always `flat` |
| `POST /api/mlx/session/clear` | Explicit session flush |

The legacy Python coordinator (`service.py`, `:3003`) is **decommissioned** as of MS-144 — it no longer starts on `brewctl up`. Its package survived it and was renamed `orchestration/mlx_coordinator/` → `orchestration/orchestrate/` (Aug 2026), since what still runs there is the engine-agnostic orchestrate sidecar, not an MLX coordinator.

---

## 12. Conversation / session management

Cofiswarm supports multi-turn conversations per agent session.

- Each broadcast optionally continues an existing session (auto-continued from the UI after the first prompt).
- The **Prompt Session** panel shows the turns of the current session; **⟲ Prompt History** reopens earlier ones.
- Session state persists in `sessions.json`; each session has an ID, agent roster, and message history.
- The streaming route emits a `session` SSE event carrying `{session_id}` before the first token so the UI can wire follow-ups to the correct session.
- `POST /api/architect/stream` with `{session_id, followup: true}` continues the thread on every engine: the prompt carries a compacted summary of the session's first request and the previous run. Without `followup` no history is sent; without `session_id` a new session is created.
- **🧹 Clear KV cache** restarts MLX servers, which drops their state, and frees llama.cpp KV slots. **+ New Prompt** starts a new session.

---

## 13. RAG (Retrieval-Augmented Generation)

### CLI indexing

```bash
# Start pgvector (convenience wrapper)
bash ccc_scripts/rag-docker-compose.sh up

# Index a directory (one path per run; off without RAG_ALLOW_FILE_INGEST=1)
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./COMPUTE/cpp/yyyyy/cpp_core --embedder hash
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./COMPUTE/orchestration --embedder hash

# Query the index
./ccc_scripts/brewctl rag query "kv router" --embedder hash
./ccc_scripts/brewctl rag query "session management" -k 5 --embedder hash
```

Filesystem indexing is off by default, which keeps application source out of the vector store. `rag index` and
`brewctl up --index-path DIR` both need `RAG_ALLOW_FILE_INGEST=1`, and exit with an error without it. A plain
`brewctl up` indexes nothing. Override the DSN with `RAG_DSN=postgresql://...`.

`ccc_scripts/rag-docker-compose.sh` subcommands: `up`, `down`, `restart`, `logs`,
`status`, `wait` (blocks until `pg_isready`), `psql` (shell into `matrix_rag`),
`nuke` (down + volume wipe). Auto-detects `docker compose` vs legacy `docker-compose`.

### Per-agent RAG targeting

Set `"use_rag": true` on individual agents in `swarm-config.json` to inject RAG context only for those agents. The `rag_top_k` field controls chunk count per agent.

### Coordinator RAG hook

When `swarm-config.json` carries `"rag": {"enabled": true}`, the C++ coordinator runs a cosine-distance ANN query and prepends a `<context source="rag">…</context>` block to the prompt before mode dispatch. Hit metadata appears in `meta.rag`.

| Embedder | Recommended `min_score` | Notes |
|---|---|---|
| `hash` (default) | `1.0` (no filter) | Distances cluster near 1.0 — stricter values drop all hits. |
| MLX / `bge` / semantic | `~0.6` | True neighbors land at 0.1–0.5; noise at 0.8+. |

Config shape: `"rag": { "enabled": true, "top_k": 3, "min_score": 1.0, "embedder": "hash" }`

## 14. Live Statistics & telemetry

The **📊 Live Statistics** tab on Workspace Prompt surfaces live runtime health:

| Element | Notes |
|---|---|
| **Auto-tune table** | Proposed context and model per agent, with advice, when a plan applies. |
| **Memory by model group** | Memory per model server against this machine's budget. |
| **KV cache by slot** | Per-port, per-slot KV use, including MLX ports. |
| **Active Agents** | Real-time cache usage per agent. **💾 Save to file** downloads a JSON snapshot. |
| **🧹 Clear KV cache** | `POST /api/clear-cache`. Frees KV slots and restarts MLX servers. It does not end the session. |

The Workspace polls `GET /api/pressure` and `GET /api/orchestrate/pressure` every second while the swarm is online. Host memory comes from `GET /api/memory`.

