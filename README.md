# Cofiswarm Desktop.

[![npm version](https://img.shields.io/npm/v/@keepdevops/cofiswarm-desktop?style=flat-square&logo=npm&color=00ccff)](https://www.npmjs.com/package/@keepdevops/cofiswarm-desktop)
[![npm downloads](https://img.shields.io/npm/dm/@keepdevops/cofiswarm-desktop?style=flat-square&color=8a8a99&label=downloads)](https://www.npmjs.com/package/@keepdevops/cofiswarm-desktop)
[![GitHub stars](https://img.shields.io/github/stars/keepdevops/cofiswarmdev?style=flat-square&logo=github&color=00ff9d)](https://github.com/keepdevops/cofiswarmdev)
[![Release](https://img.shields.io/github/actions/workflow/status/keepdevops/cofiswarmdev/release.yml?style=flat-square&label=release%20build)](https://github.com/keepdevops/cofiswarmdev/actions/workflows/release.yml)

A multi-agent local-LLM workbench for **one machine**: Apple Silicon macOS, or
Linux x64/arm64. Intel macOS is unsupported. Dispatches prompts to specialized
agents (Architect, Programmer, Security, Reviewer, …) across Flat, Pipeline,
Cascade, and Router — plus Python sidecar modes — against llama.cpp, MLX, or
vLLM. The default UI is the **Coordinator** layout (`?layout=coordinator`):
Configure Agents, then Workspace Prompt, with a live **Message pathways** graph
that shows who is speaking and the tokens as they arrive.

Multi-turn threads, pgvector RAG, per-agent circuit breakers, and a metrics
dashboard run in the React UI with no cloud dependency. Streaming is HTTP/SSE
only (no message bus). The proxy forwards `/api/architect/stream` as it arrives.

## Comparisons

### Cofiswarm Desktop vs. AI coding IDEs

| | Cofiswarm Desktop | Cursor | Aider | Cline |
|---|---|---|---|---|
| Runs fully local | **Yes** | No | Optional | Optional |
| Mix backends per agent | **MLX + llama.cpp + vLLM** | No | No | No |
| Coordinator modes | **Flat · Pipeline · Cascade · Router** | — | — | — |
| Multi-turn conversation | **Yes (per-session threads)** | Yes | Yes | Yes |
| RAG / codebase context | **Yes (pgvector, per-agent)** | Yes | Yes | Partial |

### Cofiswarm Desktop vs. MCP / agent frameworks

| | Cofiswarm Desktop | CrewAI | LangGraph | AutoGen | OpenDevin | MetaGPT |
|---|---|---|---|---|---|---|
| Core focus | **Local coding / DevOps swarm** | Role-based crews | Stateful graph workflows | Conversational multi-agent | Autonomous coding agent | Software-company sim |
| Local-first / air-gapped | **Yes (default)** | Optional | Optional | Optional | Strong | Optional |
| Backends | **MLX + llama.cpp + vLLM mixable per agent** | Any | LangChain ecosystem | Multiple + local | Ollama / local | Any |
| Pre-built agents | **13 specialised + synthesis** | User-defined | Graph nodes | Dynamic | Single + tools | Fixed dev team |
| Orchestration | **Flat · Pipeline · Cascade · Router** | Sequential / hierarchical | Graph (loops, branches) | Message-based | Tool-loop | Pipeline |
| Multi-turn sessions | **Yes (ConversationThread)** | Yes | Yes | Yes | Yes | Limited |
| RAG | **Yes (pgvector, per-agent targeting)** | Optional | Optional | Optional | Yes | Optional |
| UI | **Real-time React + layouts + code editor** | CLI | Visualisation tools | AutoGen Studio | VS Code-like | CLI |
| Hardware tuning | **Apple Silicon (MLX) + CUDA presets** | Neutral | Neutral | Neutral | Good | Neutral |
| Time to first prompt | **`npm i -g`, then `cofiswarm-desktop`** | Python crew kickoff | Graph definition | Convo setup | Docker + web UI | Python setup |

**Pick Cofiswarm Desktop** when you want privacy, multi-backend mixing, multi-turn
conversation threads, and instant specialised coding agents on local hardware —
with no cloud dependency and no API keys. **Pick CrewAI / LangGraph / AutoGen**
when you need a programmable framework for non-coding workflows or custom agent
logic. **Pick OpenDevin** for deep terminal-driven autonomous coding — or combine
it with Cofiswarm Desktop for parallel planning + deep execution.

```
┌──────────┐    ┌──────────┐    ┌─────────────────────────┐
│ React UI │───▶│  proxy   │───▶│  coordinator (C++)      │
│  :3000   │    │  :3002   │    │  :8000                  │
│ coord.   │    │  SSE     │    │  ├─ flat · pipeline ·   │
│ layout   │    │  passthru│    │  │  cascade · router    │
└──────────┘    └──────────┘    │  ├─ graph / DAG modes   │
                                │  ├─ per-mode rosters    │
                                │  ├─ presets · breaker   │
                                │  ├─ SSE · threads       │
                                │  └─▶ llama / mlx / vllm │
                                └─────────────────────────┘
orchestrate sidecar :3003        rag ingest :8001 (pgvector)
```

## Features

- **Specialised agent roles** — architect, foreman, programmer, specialist,
  security, api, database, frontend, reviewer, tester, optimizer, debugger,
  devops, scout, synthesis, documenter. Each has a tuned system prompt and a
  colour in the UI.
- **Eight orchestration modes** (selectable from the UI MODE menu):
  - `flat` — broadcast the prompt to every agent in parallel; no reducer.
  - `pipeline` — sequential chain; each agent receives the previous agent's
    output. Optional **synthesizer** agent runs last and consolidates all stage
    outputs into one final answer.
  - `cascade` — mixture-of-agents: parallel broadcast (like flat) followed by
    a synthesizer that reduces every response into one consolidated answer.
  - `router` — a classifier agent (the configured `classifier`, else the first
    `planning`-tagged agent) picks up to `max_select` agents from the per-mode
    roster, enriched with a live `Current load: …` hint built from KV-cache
    pressure. With a single routable agent it calls that agent directly (no
    "no agents selected" error).
  - **Python orchestration modes** — `map_reduce` (chunk → map → synthesize),
    `speculative` (drafter/verifier), `critic_debate` (generator/critic),
    `tree_of_thought` (branch/score/prune). Selectable from the same MODE menu
    with a `python` badge; roles are chosen in the prompt-bar controls. They run
    in the orchestrate sidecar (`:3003`).
- **Three inference engines**, mixable in one swarm:
  - **LLAMA** — `llama-server` from llama.cpp; loads `.gguf` files; uses
    `--parallel N` so same-model agents share one process. Supports KV-cache clear.
  - **MLX** — Apple Silicon / Metal; served by an external `mlx_lm server`
    (OpenAI-compatible, spawned by the proxy like vLLM); loads model directories;
    typically faster per-token on M-series. Builds compiled with
    `MATRIX_MLX_NATIVE_COORD` also expose native `/api/mlx/*` routes (MLX pressure,
    health, inflight) on the coordinator.
  - **vLLM** — optional conda env `matrix-vllm` and weights under
    `$MATRIX_MODEL_DIR/vllm/`; stack-wide via `--engine vllm` / `--profile vllm`.
    Cannot share a 12 GB card with llama.cpp.
- **Per-agent model override** — point any agent at any model file/dir from
  Configure Agents (✎ Edit).
- **Multi-turn conversation threads** — sessions auto-continue after the first
  BROADCAST. The `ConversationThread` panel shows the full turn history.
  Session state is persisted in `sessions.json` and reset by CLEAR KV.
- **Coordinator layout (default)** — `?layout=coordinator` (also the fallback
  for `?layout=default`). **Configure Agents** draws the roster and directed
  message pathways; **Workspace Prompt** keeps those pathways up while a
  prompt runs. The speaking node lights, chips show the newest tokens, and
  a finished run keeps a short first sentence on the node. The pathways
  canvas is resizable. On Workspace Prompt the LIVE/OFFLINE pill matches
  **Configure Agents** on the title row (right); Launch / Shutdown / New
  Prompt sit left under the title. On Configure Agents the stack engine
  (llama.cpp / vLLM / MLX) is a left-aligned column under the title;
  **Workspace Prompt →** is on the title row, right.
- **CodeMirror response viewer** — auto-language-detect, edit, copy, save. Each
  card has an expand (⤢) button for a full-screen editor.
- **Auto code extraction** — the `programmer` agent's first code block is pulled
  into a syntax-highlighted CODE OUTPUT pane below the grid (C++, Go, Python,
  JS, Rust, SQL, …).
- **Broadcast history** — last 10 prompts and full responses, click to reload.
- **CLEAR KV** — drop llama-server KV cache, restart MLX servers, and reset
  conversation session state between unrelated prompts.
- **Monitor popout** — live runtime telemetry: KV-cache status + per-port KV
  pressure gauge, a **Unified Memory** gauge (works on any coordinator build —
  native/INPROC report `unified_memory`, plain builds fall back to the host
  `/api/memory` snapshot), MLX per-port Q/W/D pressure, and opt-in RSS event
  feeds (`coordinator.rss.enabled`; model load/evict + token-regulation events,
  published by the in-process MLX build).
- **SAVE CODE** — export every agent's code blocks to one timestamped file.
- **One swarm config** — `swarm-config.json` (generated; see below). The
  Workspace auto-tune table sizes that roster from this machine's memory map
  (`GET /api/memory`), not from a 12/16/32 GB file.
- **Roster profiles** — which models sit on the GPU is a profile under
  `ccc_config/rosters/<name>/`, not a code change. Each agent is defined once in
  `ccc_config/agents/`; a profile only overrides placement (model, port, context…)
  for the agents it moves. `python3
  ccc_scripts/build_swarm_config.py --engine llama|vllm|mlx` / `--profile NAME`
  (or `brewctl up --engine` / `--profile`) swaps `agents[]` and keeps
  saved `coordinator` / `ui` / `rag` blocks. The engines cannot share one
  12 GB card, so the engine is stack-wide.
- **Per-agent config source of truth** — edit `ccc_config/agents/<name>.json`
  (one file per agent) and `ccc_config/coordinator.json`, then run
  `python3 ccc_scripts/build_swarm_config.py` to regenerate `swarm-config.json`
  and its `public/` copy. Both are gitignored build artifacts;
  `ccc_scripts/xxxxx/stage-dist.sh` runs the generator automatically before publish.
  Agent JSONs use `${MATRIX_MODEL_DIR}/...` for model paths; the
  `SwarmFactory` loader and the build script expand these at load time
  and fail loudly on any unresolved `${VAR}`.
- **Per-mode agent rosters** — pick which agents participate in each mode from
  the **PER-MODE ROSTER** panel. Order matters in pipeline. Empty roster ⇒
  mode falls back to the full deployed swarm. Persists across coordinator
  restarts and (with `MATRIX_SOURCE_CONFIG` set) across UI redeploys.
- **Mode presets** — save the current mode + roster + synthesizer + max_select
  under a name (`design-review`, `router-fast`, …). One click switches modes
  and applies the bundle.
- **Memory-aware profiles** — the CONFIGURE **Preset** dropdown (safe / balanced /
  max / mixed) fills the roster for a context tier, then **auto-fits it to host
  RAM** so deploying won't OOM: it projects model weights + KV against live host
  usage, prefers smaller models, then trims the least-important agents. A
  `♻ Fitted…` hint shows what changed — `safe` leaves headroom, `max` uses the most.
- **Live system-prompt editing** — pencil button next to each agent in
  CONFIGURE opens a textarea editor for that agent's `system_prompt`. Saves
  to active + source config; clears the response cache. The most useful lever
  on router quality is the classifier agent's system prompt (the configured
  `classifier`, else the first `planning`-tagged agent — often `foreman` or
  `architect`).
- **Streaming SSE dispatch** — `/api/architect/stream {prompt, session_id?}`
  honours the active mode. The proxy registers that path (and `/api/mlx/stream`)
  as chunked `text/event-stream` so tokens are not held until the coordinator
  finishes. The first event is always `session {session_id}`, used by the UI
  to wire follow-ups. Pipeline emits `stage` events; router emits `selected`;
  cascade and pipeline emit `synthesis_start` when the reducer kicks in.
  Token events light the speaking agent on Message pathways. A final
  `metrics` event carries per-agent timings.
- **Per-agent circuit breaker** — three failures in 60s open the breaker for
  30s; the agent is excluded from dispatch (and from streaming) until it
  recovers. Surfaces in `meta.excluded_unhealthy` and a red banner in the UI.
- **Retry + skip-with-warning** — one automatic retry (250ms backoff) on
  transient HTTP failures. Pipeline records failed stages in `meta.errors[]`
  and continues from the last good output instead of poisoning downstream.
  Cascade filters failed agents out of the synthesizer's input.
- **Per-run metrics dashboard** — every dispatch envelope carries
  `meta.timings { agent: { calls, total_ms, completion_tokens } }` and
  `meta.wall_ms`. The `MetricsStrip` component renders this as a per-agent
  bar chart below FINAL ANSWER. Themeable via the existing light/dark toggle.
- **RAG (opt-in)** — pgvector-backed retrieval (not sqlite-vec). Embedders
  are `hash` or `mlx`. `brewctl rag` covers `index` · `query` · `sources` ·
  `delete` · `purge-files` · `health` · `export`. `brewctl rag export
  <session> -o FILE` writes one session's agent notes as Markdown (read-only).
  `brewctl up --no-index` is a privacy control: it does not crawl the repo
  into the vector store. Indexing a directory is deliberate
  (`--index-path DIR`) and needs `RAG_ALLOW_FILE_INGEST=1`.
- **Owned shutdown** — `brewctl down` / Shutdown Agent Swarm only signal
  this stack's processes (owner marker + listener). A foreign llama-server
  on the same machine is left alone. vLLM stays on the kill list.
- **One-command distribution** — `bash ccc_scripts/build-dist.sh` compiles a complete
  `dist/` (web UI + native C++ binaries + bundled Python sidecars + config +
  `INSTALL.md`); `node ccc_scripts/bin/cofiswarm-desktop.mjs` then runs the whole stack — coordinator,
  proxy, UI, and the orchestrate + RAG-ingest Python sidecars (the latter from a
  venv built on install, or it runs C++-only). `npm i -g @keepdevops/cofiswarm-desktop` ships
  the same layout. Install/run details: `dist/INSTALL.md`.
- **Integration test suite** — `bash tests/run.sh` runs ~30 end-to-end tests
  against a coordinator wired to mock agents (no real models needed). Covers
  every mode, streaming, breaker, presets, retry/skip, prompt editing.

## Installation

New machine? Follow the step-by-step guide in **[INSTALL.md](INSTALL.md)** — it
covers both the end-user npm install (`npm i -g @keepdevops/cofiswarm-desktop`) and the
from-source developer setup (build binaries + `brewctl up`).

## Requirements

- **macOS Apple Silicon, or Linux x64/arm64.** Intel macOS is unsupported —
  `cofiswarm-desktop` refuses to run.
- **Node ≥ 22, npm ≥ 10** — React UI and the npm CLI.
- **Python ≥ 3.10** — `brewctl`, orchestration layer, MLX coordinator, and RAG pipeline.
- **C++17 toolchain (clang)** — `xcode-select --install` builds `coordinator` and `proxy`.
- **For LLAMA**: `llama-server` from llama.cpp on `PATH`.
- **For MLX**: `pip install mlx-lm` (Apple Silicon only). MLX routes are handled natively by the C++ coordinator — no separate Python process required.
- **For vLLM**: optional conda env `matrix-vllm` and weights under
  `$MATRIX_MODEL_DIR/vllm/`; launch with `--profile vllm` / `--engine vllm`.
  vLLM cannot share a 12 GB card with llama.cpp.
- **For RAG**: Docker Desktop for the pgvector container (`docker compose -f ccc_docker/pgvector/docker-compose.yml up -d`).
- **Distribution (`npm i -g @keepdevops/cofiswarm-desktop`)**: the published package bundles the C++ binaries (`dist/bin/`, fetched per-platform on install) **and** the Python sidecars (`dist/python/`); `postinstall` builds a venv from `dist/python/requirements.txt` and `cofiswarm-desktop` launches the orchestrate (:3003) + rag-ingest (:8001) sidecars alongside the coordinator/proxy. The venv builds on **macOS/arm64 and Linux alike** — `requirements.txt` carries PEP 508 markers on `mlx`/`mlx-lm`, so pip skips them off Apple Silicon. Orchestrate modes need only **Python 3**; the **MLX RAG embedder and MLX backends** are the Apple-Silicon-only parts (use the `hash` embedder elsewhere). RAG needs the pgvector container. If the venv can't be built at all, `cofiswarm-desktop` runs C++-only with orchestrate modes + RAG disabled.
- **GGUF / MLX model files on disk.** Agent profiles reference models via `${MATRIX_MODEL_DIR}/...` (defaults to `/opt/cofiswarm-desktop/models` on every OS). Override with `export MATRIX_MODEL_DIR=/your/path`, or set per-agent in the UI.

See **[INSTALL.md](INSTALL.md)** for step-by-step new-machine setup, or
**[docs/xxxxx/SETUP.md](docs/xxxxx/SETUP.md)** for a full prerequisites walkthrough and troubleshooting guide.

## Quick start

```bash
# 1. Build the C++ production binaries (coordinator + proxy; modes → build/libmatrix_modes.a; matrix_config_service)
npm run build:bin    # shipped build (native-sources.list + build_cpp_binaries.sh) → dist/bin/
#    (C++ unit-test binaries are built separately — and only when you need them — via:)
#    bash ccc_scripts/yyyyy/build_cpp_tests.sh

# 2. (optional) load env defaults — bind host 127.0.0.1, per-OS llama-server, FlashInfer sampler off
source ccc_scripts/matrix-env.sh

# 3. Pre-flight check (ports, binaries, models). `brewctl check` lists llama-server only.
./ccc_scripts/brewctl check

# 4. Bring up pgvector + sidecar + proxy + UI without crawling the repo into RAG
./ccc_scripts/brewctl up --no-index
#    or the wrapper (conda check, roster profile, then brewctl up --no-index):
#    ./ccc_scripts/cofiswarm-2-launch.sh --engine llama   # or --profile coding

# 5. Open http://localhost:3000/?layout=coordinator
#    → Configure Agents → Launch Agent Swarm
#    → Workspace Prompt → wait for LIVE → type prompt → Send

# 6. Stop everything (ownership-gated; does not pkill leftover engines by name)
./ccc_scripts/brewctl down
#    ./ccc_scripts/cofiswarm-3-down.sh
```

The coordinator listens on `:8000` once **Launch Agent Swarm** has succeeded.
Bind host is `127.0.0.1` unless you set `MATRIX_BIND_HOST` (bare `./proxy`
still defaults to `0.0.0.0` — do not run it that way). The proxy on `:3002`
fronts the coordinator API and the inference servers. MLX agents are served
by an `mlx_lm server` (one per MLX model, spawned by the proxy) over HTTP,
the same way llama.cpp and vLLM agents are. Builds with
`MATRIX_MLX_NATIVE_COORD` (default on) also expose `/api/mlx/*` on the
coordinator. Backend ids are `llama` · `mlx` · `vllm`; an agent with no
backend defaults to `llama`. Unknown ids are rejected at `/api/configure`.

## Standalone swarm-config editor

A self-contained guardrailed editor for `swarm-config.json` — useful when you
want to validate or restructure a config file outside the main React UI, or
before deploying to a new machine.

```bash
bash ccc_scripts/open-swarmconfig-editor.sh
# or open directly
open ccc_ui/tools/swarmconfig-editor.html
```

**Validation enforced before export:**
- Strict JSON + schema checks (`root.agents[]`, required agent fields, numeric ranges)
- Unique/safe agent names; duplicate backend+port collision detection
- Model/path guardrails (blocks `..`, shell metacharacters, and other unsafe sequences)

Export is disabled until all blocking errors are resolved. The downloaded file is
normalised and saved as `swarm-config.validated.json`.

**Editing features:**
- Format / minify, copy all / copy validated, drag-and-drop JSON load
- Find/replace, go-to-line, word wrap, font size, light/dark theme
- Session restore via `localStorage` (survives page reload)
- Undo/redo for programmatic edits (toolbar + **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z**)
- Merge JSON — agents merge by name; `coordinator`/`ui` blocks deep-merge
- Rename agent — updates name across roster, router, and pipeline lists
- Browser-side presets for frequently used config snippets
- Path check — basename match via File System Access API after picking a models folder
- Agent sidebar with jump links to each agent block
- Collapsible schema cheat sheet

**Keyboard shortcuts:**

| Shortcut | Action |
|---|---|
| **⌘/Ctrl+Enter** | Validate |
| **⌘/Ctrl+S** | Download when valid; re-validate otherwise |
| **⌘/Ctrl+G** | Go to line |
| **⌘/Ctrl+F** | Find |
| **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z** | Undo / redo (when stack has entries) |

## NPM scripts

| Script | What it does |
|---|---|
| `npm start` | React dev server on `:3000` |
| `npm run build` | Production React build |
| `npm run build:bin` | Build C++ coordinator + proxy into `dist/bin/` — the shipped build (`build_cpp_binaries.sh`) |
| `npm run build:bin:cmake` | Same binaries, same place, via CMake (`build_cpp_cmake.sh`) |
| `npm run stage:dist` | Stage web/config/python/launcher into `dist/` (`ccc_scripts/xxxxx/stage-dist.sh`) |
| `npm test` | Run the component test suite once (no watch) |

Lifecycle (`check` / `up` / `down` / `launch` / `shutdown` / `rag`) is `./ccc_scripts/brewctl` — see [brewctl quickstart](#brewctl-quickstart). `brewctl.py` is a symlink to that file.

## UI cheat sheet

- **Layout** — Coordinator is the default (`?layout=coordinator`).
- **Configure Agents** — title row: heading + pattern pill, **Workspace Prompt →**
  on the right. Under that, **Stack engine** then llama.cpp / vLLM / MLX,
  then the help line (all left-aligned). Pattern radios, roster ✎ Edit,
  execution graph (Add Edge / Add Node). Auto-tune when launch is over budget.
- **Workspace Prompt** — title row: heading + LIVE/OFFLINE (same size as
  Configure Agents; OFFLINE is bold white) and **← Configure Agents** on the
  right. Next row, left: Launch Agent Swarm, Shutdown Agent Swarm, New Prompt
  (and Prompt History when sessions exist). Session composer Send (empty
  prompt stays disabled).
- **Message pathways** — directed graph of who can send to whom. While a
  prompt streams, the speaking node lights and chips show live tokens; drag
  (or arrow keys on the separator) to resize the canvas.
- **MODE: FLAT/PIPELINE/CASCADE/ROUTER** — orchestration strategy (see Features).
  Graph edges on the canvas become graph-mode when the coordinator has an
  acyclic edge list.
- **PER-MODE ROSTER** — pick which agents participate in each mode.
  Synthesizer dropdown for pipeline + cascade. `max_select` for router.
  Save a named **PRESET**.
- **CLEAR KV** — wipe KV cache on llama agents and restart MLX servers; also
  resets conversation session state.
- **Prompt History** — recall earlier workspace sessions.
- **Temperature** — default `0.20`. Stay in `0.10–0.25` for code; `0.40–0.70`
  only for open-ended brainstorming.
- **Send / Cmd+Enter** — send the prompt under the active mode.
  `Shift+Enter` inserts a newline.
- **RUN METRICS** — per-agent ms + token bars after every dispatch.
- **🔴 circuit breaker open** when any agent has tripped.
- **⤢ on a card** — open that agent's full response in a CodeMirror editor.
- **SAVE CODE** — dump all extracted code to a timestamped file.
- **?** — in-app help modal; links to full docs.

## Tips

- **5–7 agents is the sweet spot for coding swarms.** 12–16 agents risks VRAM /
  KV-token exhaustion — reserve large swarms for high-level exploration.
- **CLEAR KV before every new major prompt.** The first prompt fills KV with
  context; a second unrelated prompt without clearing can leave agents reading
  contradictory instructions. CLEAR KV also resets MLX conversation state.
- **Temperature 0.10–0.25 for code.** Higher values cause agents to contradict
  each other or hallucinate new classes across a large parallel swarm.
- **Use `pipeline` for multi-step generation** (architect → programmer →
  reviewer) and `router` when only a subset of agents is relevant per prompt.
- **Use `cascade` for best-of-N.** Run agents in parallel then let the
  synthesizer pick the strongest parts of each response.
- **Save presets for recurring workflows.** Once you find a good mode + roster
  combination, save it as a preset to apply in one click next session.
- **Tune `foreman` for router quality.** The foreman system prompt is the main
  lever on classification quality — edit it live with ✏️ in CONFIGURE.
- **Mix LLAMA and MLX on Apple Silicon.** Add an MLX agent to a LLAMA swarm to
  compare Metal-optimised inference against llama.cpp on the same broadcast.

## Repository layout

The repo is grouped into `ccc_*` buckets (UI / code / infra / config / docker /
scripts / test):

```
ccc_ui/             React UI + browser tooling
  ├─ src/           App, components, hooks, api, layouts, editor
  ├─ public/        CRA static assets + index.html
  └─ tools/         Standalone swarmconfig-editor.html
ccc_code/cpp/       C++ sources
  └─ yyyyy/cpp_core/src/   coordinator + proxy + modes (flat/pipeline/cascade/router)
ccc_inf/            Python control plane (infra)
  ├─ backends/      InferenceBackend ABC + per-engine adapters (llama_cpp, mlx, vllm)
  └─ orchestration/
      ├─ manager.py     SwarmFactory: loads ccc_config/agents/*.json (Pydantic)
      ├─ orchestrate/   Orchestrate sidecar (:3003) — engine-agnostic, was mlx_coordinator/
      ├─ modes/         Plugin modes: flat/pipeline/cascade/router + …
      ├─ lifecycle/     Process lifecycle helpers
      ├─ telemetry/     structlog JSON logging + Prometheus /metrics
      └─ rag/           pgvector chunker / embedder / store / retrieve
ccc_config/
  ├─ system_cluster.yaml   Global infra (ports, modes, presets)
  └─ agents/*.json         One file per agent (13; built → swarm-config.json)
ccc_docker/
  ├─ pgvector/      docker-compose for Postgres+pgvector (RAG)
  └─ production/    Production container assets
ccc_scripts/
  ├─ brewctl              Unified Python CLI (check/launch/shutdown/up/down/rag)
  ├─ brewctl.py           Symlink to brewctl — do not resurrect a second copy
  ├─ bin/cofiswarm-desktop.mjs  npm CLI launcher (`cofiswarm-desktop`)
  ├─ yyyyy/native-sources.list  One list for bash + CMake coordinator/proxy sources
  ├─ yyyyy/build_cpp_binaries.sh  C++ shipped build (`npm run build:bin`, build-dist.sh)
  ├─ yyyyy/build_cpp_cmake.sh     Same build via CMake (`npm run build:bin:cmake`)
  ├─ yyyyy/build_cpp_tests.sh     C++ unit-test binaries (built separately)
  ├─ build_swarm_config.py  Merge ccc_config/agents/*.json → swarm-config.json
  ├─ migrate_swarm_config.py  Split legacy swarm-config.json → ccc_config/agents/
  └─ rag-docker-compose.sh  pgvector stack wrapper (up/down/psql/nuke/…)
ccc_test/           Launcher / package-root tests (`node --test ccc_test/launcher/*.test.mjs`)
licensing/ legal/ licensing-server/
craco.config.js     CRA override — relocates the app to ccc_ui/ (incl. jest paths)
swarm-config.json   Generated merged agent config (gitignored)
docs/               Documentation
  ├─ HELP.md        Quick-reference: controls, modes, agents, issues
  ├─ CAPABILITIES.md  Full API, SSE events, env vars, internals reference
  ├─ rag-history-only.md  brewctl rag export for OpenHands
  └─ xxxxx/         SETUP.md (prerequisites/build) + USER_MANUAL.md (usage guide)
```

### brewctl quickstart

```bash
# Pre-flight: verify ports, binaries, and models
./ccc_scripts/brewctl check

# pgvector + sidecar + proxy + UI (does not index the repo)
./ccc_scripts/brewctl up --no-index
./ccc_scripts/brewctl up --engine vllm --no-index   # stack-wide engine

# Stop everything (owned processes only)
./ccc_scripts/brewctl down
```

**RAG (requires Docker + pgvector):**

```bash
# Start the pgvector container (or use the convenience wrapper)
bash ccc_scripts/rag-docker-compose.sh up

# Index a directory (auto-runs on `brewctl launch` when container is running)
python3 ccc_scripts/brewctl rag index ./ccc_code/cpp --embedder hash

# Index multiple directories
python3 ccc_scripts/brewctl rag index ./ccc_code/cpp ./ccc_inf/orchestration --embedder hash

# Query the index
python3 ccc_scripts/brewctl rag query "kv router" --embedder hash
python3 ccc_scripts/brewctl rag query "session management" --top-k 5 --embedder hash

# Export one session's agent notes as Markdown (read-only)
python3 ccc_scripts/brewctl rag export <session> -o notes.md

# Re-index after code changes (requires RAG_ALLOW_FILE_INGEST=1)
RAG_ALLOW_FILE_INGEST=1 python3 ccc_scripts/brewctl rag index . --embedder hash --force
```

`ccc_scripts/rag-docker-compose.sh` wraps the pgvector stack with subcommands:
`up`, `down`, `restart`, `logs`, `status`, `wait` (blocks until `pg_isready`),
`psql` (shell into `matrix_rag`), and `nuke` (down + volume wipe).
Auto-detects `docker compose` vs legacy `docker-compose`.

Conda env: `conda env update -n vllm-env -f environment.yml`.
Tests: `pytest ccc_code/cpp/yyyyy/tests/modes ccc_code/cpp/yyyyy/tests/telemetry ccc_code/cpp/yyyyy/tests/rag`.

### Coordinator RAG hook (opt-in)

When `swarm-config.json` carries a top-level `"rag"` block with `"enabled": true`,
the C++ coordinator injects retrieved context into every dispatch:

1. Embeds the prompt using the hash embedder (`ccc_code/cpp/yyyyy/cpp_core/src/rag_embed.cpp`,
   byte-matched against `ccc_inf/orchestration/rag/embed.py:HashEmbedder`).
2. Runs a cosine-distance ANN query against the `chunks` table in pgvector.
3. Prepends a `<context source="rag">…</context>` block to the prompt before
   mode dispatch.

Hit metadata appears under `meta.rag` in the response envelope. Override the
DSN with `RAG_DSN=postgresql://...`. Only the `hash` embedder is wired into
the C++ coordinator; the MLX/bge semantic path remains Python-only (CLI).

**Per-agent targeting:** set `"use_rag": true` on individual agents in
`swarm-config.json` to inject RAG context only for those roles.

**Request-level override:**

```json
POST /api/architect { "prompt": "...", "use_rag": true, "rag_top_k": 5 }
```

**Config shape:**

```json
"rag": { "enabled": true, "top_k": 3, "min_score": 1.0, "embedder": "hash" }
```

`min_score` is a **cosine distance ceiling** — a hit is kept when
`distance <= min_score` (0 = identical, 1 = orthogonal, 2 = opposite).

| Embedder | Recommended `min_score` | Notes |
|---|---|---|
| `hash` (default) | `1.0` (no filter) | Distances cluster near 1.0 — anything stricter drops every hit. |
| MLX / `bge` / semantic | `~0.6` | True neighbors land at 0.1–0.5; noise at 0.8+. Tighten per-prompt via the UI slider. |

## Coordinator HTTP API (cheat sheet)

C++ coordinator on `:8000`. See [docs/CAPABILITIES.md](docs/CAPABILITIES.md) for the full reference.

| Method · Path | Purpose |
|---|---|
| `GET  /api/health` | Liveness check. |
| `GET  /api/agents` | Active agent list. |
| `GET  /api/modes` · `GET /api/modes/active` | List modes / read active. |
| `POST /api/modes/active {mode}` | Switch active mode. |
| `GET  /api/modes/<name>/agents` | Per-mode roster + synthesizer + max_select. |
| `PUT  /api/modes/<name>/agents {agents, synthesizer?, max_select?}` | Edit roster. |
| `GET  /api/presets` · `PUT /api/presets/<name>` · `DELETE /api/presets/<name>` · `POST /api/presets/<name>/apply` | Preset CRUD + apply. |
| `PUT  /api/agents/<name>/prompt {system_prompt}` | Live system-prompt edit; clears response cache; persists to active + source config. |
| `GET  /api/health/agents` | Per-agent circuit-breaker snapshot. |
| `GET  /api/pressure` | Per-port KV / queue pressure. |
| `POST /api/architect {prompt, temperature?, use_rag?, rag_top_k?, session_id?}` | Dispatch under active mode → `{mode, agents, final, meta}`. |
| `POST /api/architect/stream {prompt, session_id?}` | SSE dispatch. Events: `session`, `token`, `agent_done`, `stage` (pipeline), `selected` (router), `synthesis_start` (cascade/pipeline), `metrics`, `done`. |
| `POST /api/clear-cache` | Clear all KV slots and reset MLX session state. |
| `POST /api/cache/clear` · `POST /api/cache/config` · `GET /api/cache` | Response cache management. |

### Persistence model

| What | Where | Lifetime |
|---|---|---|
| Per-mode rosters, presets | Active config (`--config <path>`, default `~/.matrix/run/matrix-active-config.json`) | Survives coordinator restart. |
| Per-mode rosters, presets (durable) | Source config (`MATRIX_SOURCE_CONFIG=<path>`, e.g. `swarm-config.json`) | Survives UI redeploy — `proxy_configure` reads `coordinator.modes` + `coordinator.presets` from source on each deploy. |
| Agent system prompts | Both active + source config on every `PUT /api/agents/<name>/prompt` | Immediate + durable when `MATRIX_SOURCE_CONFIG` is set. |
| Conversation sessions | `sessions.json` in the project root | Persists across restarts; cleared per-session by CLEAR KV. |
| Response cache | In-memory; managed via `/api/cache/*` | Cleared on coordinator restart or explicit `POST /api/cache/clear`. |
| RAG index | pgvector `chunks` table (Docker container) | Persists across restarts; re-index with `brewctl rag index`. |

Set `MATRIX_SOURCE_CONFIG` to make mode/preset/prompt edits survive a UI redeploy:

```bash
export MATRIX_SOURCE_CONFIG=/path/to/swarm-config.json
python3 ccc_scripts/brewctl launch
```

## Tests

```bash
# C++ coordinator integration suite (mock agents, no real models, ~30 s)
bash ccc_code/cpp/yyyyy/tests/run.sh                 # full suite
bash ccc_code/cpp/yyyyy/tests/run.sh -k breaker      # filter by name
bash ccc_code/cpp/yyyyy/tests/run.sh -x              # stop on first failure

# Python unit + integration tests
pytest ccc_code/cpp/yyyyy/tests/modes ccc_code/cpp/yyyyy/tests/telemetry ccc_code/cpp/yyyyy/tests/rag

# Native MLX coordinator route tests
pytest ccc_code/cpp/yyyyy/tests/mlx_coordinator

# Chaos suite (llama-server + MLX coordinator fault injection)
pytest ccc_code/cpp/yyyyy/tests/test_chaos.py

# React UI (coordinator pathways, resize, …)
npm test

# Launcher / package-root
node --test ccc_test/launcher/*.test.mjs
```

The C++ integration harness (`ccc_code/cpp/yyyyy/tests/conftest.py`) spins up
mock agents on isolated ports and runs the real coordinator binary — no real
models needed.

| File | Coverage |
|---|---|
| `test_modes.py` | Dispatch shape for all four modes, roster overrides, synthesis. |
| `test_streaming.py` | SSE event taxonomy per mode, breaker × stream interaction. |
| `test_breaker.py` | 3-failure trip, cooldown, exclusion in `meta.excluded_unhealthy`. |
| `test_presets.py` | CRUD + apply + unknown-agent dropping. |
| `test_resilience.py` | Retry-on-transient, pipeline skip-with-warning, cascade filtering. |
| `test_metrics.py` | `meta.timings` population, reset between dispatches, streaming `metrics` event. |
| `test_prompts.py` | Live prompt edit takes effect on next dispatch. |
| `test_kv_pressure.py` | KV / queue pressure endpoint and router load hint. |
| `test_chaos.py` | Fault injection for llama-server + MLX coordinator (timeouts, crashes, port conflicts). |
| `test_build_swarm_config.py` | Config generation from `ccc_config/agents/*.json`. |
| `test_port_sweep_ownership.py` / `test_shutdown_name_kills.py` | Shutdown and port sweep only signal owned processes. |
| `tests/mlx_coordinator/` | MLX coordinator serialisation, session management, service helpers. |
| `tests/modes/` | Python orchestration mode plugins (flat/pipeline/cascade/router + speculative/map_reduce/…). |
| `tests/rag/` | pgvector chunker, embedder, store, retrieve, hash embedder byte-match. |
| `tests/telemetry/` | structlog JSON output, Prometheus `/metrics` endpoint. |

## Documentation

- **[INSTALL.md](INSTALL.md)** — step-by-step install for a new machine (npm end-user + from-source dev paths).
- **[docs/xxxxx/SETUP.md](docs/xxxxx/SETUP.md)** — prerequisites, build steps, model paths, first-run walkthrough, and troubleshooting.
- **[docs/HELP.md](docs/HELP.md)** — quick-reference: UI controls, modes, agent roles, common issues.
- **[docs/xxxxx/USER_MANUAL.md](docs/xxxxx/USER_MANUAL.md)** — end-to-end usage guide: configuring swarms, orchestration modes, conversation threads, presets, RAG, layouts, metrics, resilience, and best practices.
- **[docs/rag-history-only.md](docs/rag-history-only.md)** — `brewctl rag export` of one session as Markdown.
- **[docs/CAPABILITIES.md](docs/CAPABILITIES.md)** — full API reference: every endpoint, SSE event taxonomy, env vars, circuit breaker constants, MLX coordinator, session management, layouts, and RAG internals.
- **In-app help (?)** — quick-start, UI controls, agent roles, and tips without leaving the browser.

## License

**Proprietary commercial software — not open source.** All rights reserved
© 2026 Coficube (Bret Kuhne). Use requires a paid license:

- **Desktop** — single device, non-networked, **one-time** purchase (perpetual):
  [legal/LICENSE-DESKTOP.md](legal/LICENSE-DESKTOP.md)
- **Server** — networked / multi-user, **subscription**:
  [legal/LICENSE-SERVER.md](legal/LICENSE-SERVER.md)

See [LICENSE.md](LICENSE.md). Purchase / contact: **keepdevops@gmail.com**. Bundled
third-party components (e.g. cpp-httplib, nlohmann/json) remain under their own MIT
licenses.

> **Note:** the licence terms above are unchanged, but the runtime **no longer
> enforces** them — the key check was removed from `cofiswarm-desktop.mjs`, so the stack
> starts without activation and `cofiswarm-desktop activate` is now a no-op. The signing and
> verification tooling (`licensing/`, `licensing-server/`) is still present and
> functional; nothing re-enables the gate on its own.
