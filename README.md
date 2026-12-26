# Cofiswarm Desktop.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-00ccff?style=flat-square)](LICENSE.md)
[![Platform: Apple Silicon and Linux](https://img.shields.io/badge/platform-Apple%20Silicon%20%7C%20Linux-8a8a99?style=flat-square)](INSTALL.md)
[![GitHub stars](https://img.shields.io/github/stars/keepdevops/cofiswarmdev?style=flat-square&logo=github&color=00ff9d)](https://github.com/keepdevops/cofiswarmdev)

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

- **Specialised agent roles** — architect, foreman, programmer, security,
  database, frontend, reviewer, tester, optimizer, debugger, reasoner, scout,
  synthesis. Each has a tuned system prompt and a
  colour in the UI.
- **Eight orchestration modes** (selectable from the mode selector on Workspace Prompt):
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
    `tree_of_thought` (branch/score/prune). Selectable from the same mode selector
    with a `python` badge; roles are chosen beside it. They run
    in the orchestrate sidecar (`:3003`).
- **Three inference engines**, mixable in one swarm:
  - **llama.cpp** — `llama-server` from llama.cpp; loads `.gguf` files; uses
    `--parallel N` so same-model agents share one process. Supports KV-cache clear.
  - **MLX** — Apple Silicon / Metal; served by an external `mlx_lm server`
    (OpenAI-compatible, spawned by the proxy like vLLM); loads model directories;
    typically faster per-token on M-series. Builds compiled with
    `MATRIX_MLX_NATIVE_COORD` also expose native `/api/mlx/*` routes (MLX pressure,
    health, inflight) on the coordinator.
  - **vLLM** — optional conda env `matrix-vllm` and weights under
    `$MATRIX_MODEL_DIR/vllm/`; stack-wide via `--engine vllm` / `--profile NAME` once you create a vLLM
    profile (`DATA/config/rosters/README.md`).
    Cannot share a GPU with llama.cpp.
- **Per-agent model override** — point any agent at any model file/dir from
  Configure Agents (✎ Edit).
- **Multi-turn sessions** — sessions auto-continue after the first prompt. The
  **Prompt Session** panel shows the turns. Session state is persisted in
  `sessions.json`; **+ New Prompt** starts a new session.
- **Coordinator layout (default)** — `?layout=coordinator` (also the fallback
  for `?layout=default`). **Configure Agents** draws the roster and directed
  message pathways; **Workspace Prompt** keeps those pathways up on its
  **Messages** tab while a prompt runs. The speaking node lights, chips show
  the newest tokens, and a finished run keeps a short first sentence on the
  node. The pathways
  canvas is resizable. On Workspace Prompt the LIVE/OFFLINE pill matches
  **Configure Agents** on the title row (right); Launch / Shutdown / New
  Prompt sit left under the title. On Configure Agents the stack engine
  (llama.cpp / vLLM / MLX) is a left-aligned column under the title;
  **Workspace Prompt →** is on the title row, right.
- **CodeMirror code blocks** — code in a reply lands in an editor with language
  detection and buttons to edit, copy, open and save.
- **⟲ Prompt History** — reopen earlier sessions from Workspace Prompt.
- **🧹 Clear KV cache** — on Live Statistics: free KV slots and restart MLX servers
  between unrelated prompts.
- **📊 Live Statistics** — Memory by model group, KV cache by slot and Active Agents,
  with **💾 Save to file** for a JSON snapshot. Opt-in RSS event routes
  (`coordinator.rss.enabled`) are API only.
- **One swarm config** — `swarm-config.json` (generated; see below). The
  Workspace auto-tune table sizes that roster from this machine's memory map
  (`GET /api/memory`), not from a 12/16/32 GB file.
- **Roster profiles** — which models sit on the GPU is a profile under
  `DATA/config/rosters/<name>/`, not a code change. Each agent is defined once in
  `DATA/config/agents/`; a profile only overrides placement (model, port, context…)
  for the agents it moves. `python3
  ccc_scripts/build_swarm_config.py --engine llama|vllm|mlx` / `--profile NAME`
  (or `brewctl up --engine` / `--profile`) swaps `agents[]` and keeps
  saved `coordinator` / `ui` / `rag` blocks. The engines cannot share one
  GPU, so the engine is stack-wide.
- **Per-agent config source of truth** — edit `DATA/config/agents/<name>.json`
  (one file per agent) and `DATA/config/coordinator.json`, then run
  `python3 ccc_scripts/build_swarm_config.py` to regenerate `swarm-config.json`
  and its `public/` copy. Both are gitignored build artifacts;
  `ccc_scripts/xxxxx/stage-dist.sh` runs the generator automatically before publish.
  Agent JSONs use `${MATRIX_MODEL_DIR}/...` for model paths; the
  `SwarmFactory` loader and the build script expand these at load time
  and fail loudly on any unresolved `${VAR}`.
- **Per-mode agent rosters** — set which agents participate in each mode in the
  coordinator config (`/api/modes/<mode>/agents` reads them). Order matters in pipeline. Empty roster ⇒
  mode falls back to the full deployed swarm. Persists across coordinator
  restarts and (with `MATRIX_SOURCE_CONFIG` set) across UI redeploys.
- **Mode presets** — `/api/presets` saves the current mode + roster + synthesizer
  + max_select under a name. API only; the UI saves drawn graphs instead
  (`/api/graphs`, below).
- **Execution graphs (DAGs)** — a graph you draw on Configure Agents runs as
  drawn. Nodes with no unmet dependency run in parallel, layer by layer; each
  node receives its predecessors' outputs, and an optional synthesizer reduces
  the last round. A graph with a loop replays up to **Rounds** times (default
  2, at most 10; an acyclic graph runs once) and stops early when every loop
  ends in SHIP. A graph can also route: the **router** node picks among its
  successors and only those run (a router that picks nothing usable runs them
  all). Save a graph under a name and it becomes its own mode in the selector.
  Graphs drive the streaming path only; non-streaming `/api/architect` runs
  the saved graph's base mode (cascade by default) over that mode's own
  roster, not the graph's nodes. Edges saved on a built-in
  mode are ignored. K rounds means K× the fan-out, and a layer is only truly
  parallel when its nodes sit on different model servers.
- **⚡ Auto-tune to fit budget** — on Configure Agents: projects model weights + KV
  against this machine's memory and proposes context and model changes so launching
  won't run out of memory. **↺ Restore defaults** undoes it.
- **Live system-prompt editing** — `PUT /api/agents/<name>/prompt` replaces an
  agent's `system_prompt` (**✎ Edit → Role / Prompt** changes it at the next launch). Saves
  to active + source config; clears the response cache. The most useful lever
  on router quality is the classifier agent's system prompt (the configured
  `classifier`, else the first `planning`-tagged agent — often `foreman` or
  `architect`).
- **Streaming SSE dispatch** — `/api/architect/stream {prompt, temperature?, session_id?}`
  honours the active mode. A `temperature` from 0 to 2 is applied to every agent
  for that run; omitted or null leaves each agent's own. Workspace Prompt sends
  0.7. The proxy registers that path (and `/api/mlx/stream`)
  as chunked `text/event-stream` so tokens are not held until the coordinator
  finishes. A `session {session_id, run_id}` event arrives last, just before
  `done`, and the UI uses it to wire follow-ups. Pipeline emits `stage` events; router emits `selected`;
  cascade and pipeline emit `synthesis_start` when the reducer kicks in. A
  graph run emits `stage` (with `layer` and `round`), `route` when a router
  picks, and `graph_stop` when SHIP ends the rounds early.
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
  `meta.wall_ms`, and the SSE stream ends with the same payload. No UI panel
  shows it yet.
- **RAG (opt-in)** — pgvector-backed retrieval (not sqlite-vec). Embedders
  are `mlx` on macOS and `llama` on Linux (a llama.cpp embedding server on
  `RAG_EMBED_PORT`); `hash` is not semantic and is for tests only. `brewctl rag` covers `index` · `query` · `sources` ·
  `delete` · `purge-files` · `health` · `export`. `brewctl rag export
  <session> -o FILE` writes one session's agent notes as Markdown (read-only).
  `brewctl up --no-index` is a privacy control: it does not crawl the repo
  into the vector store. Indexing a directory is deliberate
  (`--index-path DIR`) and needs `RAG_ALLOW_FILE_INGEST=1`.
- **Lessons (opt-in, off by default)** — a lesson is one short note written
  from a run you upvoted, stored in the same pgvector database and recalled
  into later prompts that are close to it (request field `use_lessons`).
  Defaults: Save answers on, Recall off, Lessons off. At most 3 lessons are
  recalled (1200 chars, cosine distance ≤ 0.25, 2 s for the whole search); a
  lesson stops being recalled once its downs − ups ≥ 2. Only the first run
  of a session can become a lesson, and only when you upvoted it. Test
  verdicts, follow-ups, stopped runs and runs with Save off never do. Lessons
  stay off by default because they did not measurably help in a local check
  (16/20 checkable prompts off, 17/20 on, at about 2× the prompt tokens). The
  first recall after the sidecar starts can report "Lessons are unavailable"
  while the `mlx` embedder warms up.
- **Owned shutdown** — `brewctl down` / Shutdown Agent Swarm only signal
  this stack's processes (owner marker + listener). A foreign llama-server
  on the same machine is left alone. vLLM stays on the kill list.
- **One-command distribution** — `bash ccc_scripts/build-dist.sh` compiles a complete
  `dist/` (web UI + native C++ binaries + bundled Python sidecars + config +
  `INSTALL.md`); `node ccc_scripts/bin/cofiswarm-desktop.mjs` then runs the whole stack — coordinator,
  proxy, UI, and the orchestrate + RAG-ingest Python sidecars (the latter from a
  venv built on install, or it runs C++-only). `npm pack` turns the same `dist/` into a
  package that installs the `cofiswarm-desktop` command with `npm i -g`. Install/run details:
  `dist/INSTALL.md` and [docs/install-npm-macos.md](docs/install-npm-macos.md).
- **Test suite** — `TESTS/run.sh` (local-only, not in the repo) runs one standalone
  suite per layer: data, compute, presentation, contract and tooling. The contract
  layer runs the built coordinator against mock agents (no real models needed) and
  covers every mode, streaming, breaker, presets, retry/skip, prompt editing.

## Benchmarks

Same GGUFs and harness (`python3 -m bench` in `ccc_scripts/`; see
`ccc_scripts/bench/README.md`) on two machines: Apple M3 Max with Metal, and
Ubuntu x64 with **no GPU**. Decode on the CPU box is about 150–700× slower; a
full coordinator mode run there hits the coordinator’s ~180 s first-token and
~510 s wall budgets.

### Apple M3 Max (Metal)

Measured 26 Dec 2026 on **Apple M3 Max, 36 GB**, llama.cpp on Metal (three GPU
groups). `python3 -m bench engine --engine llama --reps 3` then
`python3 -m bench modes --reps 3`. Medians of 3; 0 errors. CPU pin is lifted on
macOS, so these groups ran on GPU.

### Engine — serial decode (direct llama-server)

| Port | Model (Q4_K_M) | Workload | TTFT s | Total s | Tokens | Decode t/s | E2E t/s |
|---|---|---|---:|---:|---:|---:|---:|
| :8080 | qwen2.5-coder-7b-instruct | short | 0.02 | 1.98 | 105 | 53.06 | 52.98 |
| :8080 | qwen2.5-coder-7b-instruct | medium | 0.02 | 4.82 | 256 | 53.10 | 53.06 |
| :8080 | qwen2.5-coder-7b-instruct | long | 0.02 | 9.64 | 512 | 53.16 | 53.13 |
| :8081 | Phi-4-mini-instruct | short | 0.01 | 1.63 | 128 | 78.61 | 78.51 |
| :8081 | Phi-4-mini-instruct | medium | 0.02 | 3.26 | 256 | 78.62 | 78.51 |
| :8081 | Phi-4-mini-instruct | long | 0.02 | 5.14 | 404 | 78.68 | 78.58 |
| :8082 | Llama-3.2-1B-Instruct | short | 0.01 | 0.50 | 106 | 216.95 | 216.15 |
| :8082 | Llama-3.2-1B-Instruct | medium | 0.01 | 1.18 | 256 | 216.85 | 216.40 |
| :8082 | Llama-3.2-1B-Instruct | long | 0.01 | 2.36 | 512 | 217.57 | 216.80 |

### Engine — concurrency (N=4)

| Port | Model | N | Wall s | Tokens | Aggregate t/s | TTFT p50 s | TTFT max s |
|---|---|---:|---:|---:|---:|---:|---:|
| :8080 | qwen 7B | 4 | 7.11 | 961 | 135.23 | 0.29 | 0.29 |
| :8081 | Phi-4-mini | 4 | 4.62 | 941 | 203.51 | 0.16 | 0.16 |
| :8082 | Llama 1B | 4 | 4.72 | 1024 | 216.90 | 2.36 | 3.54 |

### Coordinator modes — fixed 6-agent roster

Same roster for every mode (`architect`, `database`, `debugger`, `frontend`,
`optimizer`, `synthesis`). End-to-end through proxy + coordinator + engines.

| Mode | Prompt | TTFB s | Total s | Tokens | tok/s | Agents | stdev s |
|---|---|---:|---:|---:|---:|---:|---:|
| flat | short | 0.58 | 20.34 | 1790 | 93.51 | 5 | 1.45 |
| flat | medium | 0.69 | 18.57 | 2112 | 119.05 | 5 | 0.60 |
| flat | long | 0.92 | 30.31 | 3307 | 107.33 | 5 | 2.68 |
| pipeline | short | 0.14 | 50.66 | 3734 | 67.31 | 6 | 9.29 |
| pipeline | medium | 0.19 | 43.50 | 3003 | 68.42 | 6 | 6.61 |
| pipeline | long | 0.31 | 76.13 | 5369 | 70.53 | 6 | 8.97 |
| cascade | short | 0.59 | 27.01 | 2585 | 95.69 | 6 | 3.26 |
| cascade | medium | 0.80 | 30.57 | 2729 | 99.33 | 6 | 3.19 |
| cascade | long | 0.92 | 35.13 | 3407 | 100.40 | 6 | 3.21 |
| router | short | 0.96 | 9.64 | 973 | 96.70 | 3 | 4.19 |
| router | medium | 1.15 | 14.47 | 1448 | 101.20 | 3 | 1.99 |
| router | long | 1.41 | 21.38 | 1888 | 88.32 | 3 | 4.06 |

Router is fastest (fewest agents). Pipeline is slowest and noisiest. Flat and
cascade sit in the middle at about 90–120 tok/s.

### Ubuntu x64, no GPU

Measured 26 Dec 2026 on **Linux x64, 4 vCPU Intel Xeon, 16 GB RAM**, no NVIDIA
device (`nvidia-smi` absent). llama.cpp still spawned Phi-4-mini and Qwen 7B
with `--n-gpu-layers 99`; they ran on CPU. Llama 3.2 1B was `--device none`.
Engine: `python3 -m bench engine --engine llama --include-cpu --reps 1 --concurrency 1`.
1B used the harness CPU workloads (32 / 64 / 128 max tokens); the other two used
the full 128 / 256 / 512 caps. 0 errors. Concurrency N=4 was not run: there is
no GPU batching engine on this host.

| Port | Model (Q4_K_M) | Workload | TTFT s | Total s | Tokens | Decode t/s | E2E t/s |
|---|---|---|---:|---:|---:|---:|---:|
| :8086 | qwen2.5-coder-7b-instruct | short | 6.29 | 302.93 | 81 | 0.27 | 0.27 |
| :8086 | qwen2.5-coder-7b-instruct | medium | 10.45 | 772.27 | 256 | 0.33 | 0.33 |
| :8086 | qwen2.5-coder-7b-instruct | long | 13.04 | 1627 | 512 | 0.32 | 0.31 |
| :8084 | Phi-4-mini-instruct | short | 2.87 | 202.57 | 128 | 0.64 | 0.63 |
| :8084 | Phi-4-mini-instruct | medium | 6.24 | 393.37 | 256 | 0.66 | 0.65 |
| :8084 | Phi-4-mini-instruct | long | 12.36 | 630.02 | 371 | 0.60 | 0.59 |
| :8085 | Llama-3.2-1B-Instruct | short | 0.72 | 34.34 | 32 | 0.92 | 0.93 |
| :8085 | Llama-3.2-1B-Instruct | medium | 2.39 | 42.97 | 64 | 1.55 | 1.49 |
| :8085 | Llama-3.2-1B-Instruct | long | 7.20 | 99.80 | 128 | 1.37 | 1.28 |

llama-server self-reported **medium** predict: Qwen 0.37 t/s, Phi 0.51 t/s,
1B 1.30 t/s.

Decode vs the same models on M3 Max (long workload):

| Model | M3 Max t/s | Ubuntu CPU t/s | M3 / CPU |
|---|---:|---:|---:|
| Llama-3.2-1B | 217.57 | 1.37 | ~159× |
| Phi-4-mini | 78.68 | 0.60 | ~131× |
| qwen2.5-coder-7b | 53.16 | 0.32 | ~166× |

#### Coordinator modes on Ubuntu CPU

Same 6-agent pin as M3. `--reps 1`. **flat** returned after the coordinator
budget on every prompt (5 agents still marked done). pipeline / cascade /
router were not finished: each prompt is another ~510 s wall and the sequential
pipeline is longer still.

| Mode | Prompt | TTFB s | Total s | Tokens | tok/s | Agents | stdev s |
|---|---|---:|---:|---:|---:|---:|---:|
| flat | short | 180.06 | 510.13 | — | — | 5 | — |
| flat | medium | 180.20 | 510.21 | — | — | 5 | — |
| flat | long | 180.15 | 510.23 | — | — | 5 | — |
| pipeline | short | — | — | — | — | — | not run |
| pipeline | medium | — | — | — | — | — | not run |
| pipeline | long | — | — | — | — | — | not run |
| cascade | short | — | — | — | — | — | not run |
| cascade | medium | — | — | — | — | — | not run |
| cascade | long | — | — | — | — | — | not run |
| router | short | — | — | — | — | — | not run |
| router | medium | — | — | — | — | — | not run |
| router | long | — | — | — | — | — | not run |

Warmup for flat was 487 s. These numbers show the CPU-only floor, not a
topology ranking. Use the M3 table for that.

These are one-machine numbers on this hardware and this roster, not a
cross-engine bake-off.

## Installation

New machine? Follow the step-by-step guide in **[INSTALL.md](INSTALL.md)** — it
covers the end-user tarball and the from-source developer setup (build binaries +
`brewctl up`). To run the `cofiswarm-desktop` command installed with npm on a Mac, see
**[docs/install-npm-macos.md](docs/install-npm-macos.md)**.

## Requirements

Full table with install commands: [INSTALL.md](INSTALL.md#prerequisites). On a Mac,
`bash ccc_scripts/install-macos.sh --check-only` reports what is missing and
`--yes` installs and builds it. On Linux, install Miniforge, then
`bash ccc_scripts/install-linux.sh --check-only` and
`bash ccc_scripts/install-linux.sh --yes --conda --models`
([INSTALL.md](INSTALL.md#path-b--from-source-developers)).

- **macOS 14 or newer on Apple Silicon, or Linux x64/arm64.** Intel macOS is unsupported —
  `cofiswarm-desktop` refuses to run.
- **Node ≥ 22, npm ≥ 10** — React UI and the npm CLI.
- **conda env `vllm-env`** (Python 3.11, from `environment.yml`) — `brewctl`, orchestration layer, and RAG pipeline. The tarball (Path A) needs only Python ≥ 3.10 for its venv.
- **C++17 toolchain (clang)** — `xcode-select --install` builds `coordinator` and `proxy`; Homebrew `cmake`, `pkg-config`; conda (the build fetches `libpq` from conda-forge and compiles `prometheus-cpp`, for macOS 14).
- **For llama.cpp**: a static `llama-server` at `/opt/cofiswarm-desktop/llama.cpp/build/bin/` — `bash ccc_scripts/llama.sh` builds it on macOS; `MATRIX_LLAMA_SERVER` overrides.
- **For MLX**: included in `environment.yml` (Apple Silicon only). MLX routes are handled natively by the C++ coordinator — no separate Python process required.
- **For vLLM**: optional conda env `matrix-vllm` and weights under
  `$MATRIX_MODEL_DIR/vllm/`; create a vLLM profile (`DATA/config/rosters/README.md`), then launch with
  `--profile NAME` / `--engine vllm`.
  vLLM cannot share a GPU with llama.cpp.
- **For RAG**: Docker Desktop for the pgvector container (`docker compose -f ccc_docker/pgvector/docker-compose.yml up -d`).
- **Distribution (`npm i -g @keepdevops/cofiswarm-desktop`)**: the package bundles the C++ binaries and their Homebrew dylibs (`dist/bin/`, built for the packing host's platform) **and** the Python sidecars (`dist/python/`); `postinstall` builds a venv from `dist/python/requirements.txt` and `cofiswarm-desktop` launches the orchestrate (:3003) + rag-ingest (:8001) sidecars alongside the coordinator/proxy. The venv builds on **macOS/arm64 and Linux alike** — `requirements.txt` carries PEP 508 markers on `mlx`/`mlx-lm`, so pip skips them off Apple Silicon. Orchestrate modes need only **Python ≥ 3.11** (`postinstall` looks for one on PATH — stock macOS `python3` is 3.9, so install e.g. `brew install python@3.12` — and rebuilds a venv left on an older Python); the **MLX RAG embedder and MLX backends** are the Apple-Silicon-only parts (use the `hash` embedder elsewhere). RAG needs the pgvector container. If the venv can't be built at all, `cofiswarm-desktop` runs C++-only with orchestrate modes + RAG disabled.
- **GGUF / MLX model files on disk.** Agent profiles reference models via `${MATRIX_MODEL_DIR}/...` (built-in default `/opt/cofiswarm-desktop/models` on every OS). The Linux installer puts them in `/etc/opt/llama/models` and exports `MATRIX_MODEL_DIR` there. Override with `export MATRIX_MODEL_DIR=/your/path`, or set per-agent in the UI. `cofiswarm-desktop models` downloads the roster's missing GGUF files after checking they fit this machine's GPU memory.

See **[INSTALL.md](INSTALL.md)** for step-by-step new-machine setup, or
**[docs/xxxxx/SETUP.md](docs/xxxxx/SETUP.md)** for a full prerequisites walkthrough and troubleshooting guide.

## Quick start

```bash
# 1. Build the C++ production binaries (coordinator + proxy; modes → build/libmatrix_modes.a)
npm run build:bin    # shipped build (native-sources.list + build_cpp_binaries.sh) → dist/bin/

# 2. (optional) load env defaults — bind host 127.0.0.1, per-OS llama-server, FlashInfer sampler off
source ccc_scripts/matrix-env.sh

# 3. Pre-flight check (ports, binaries, models). `brewctl check` lists llama-server only.
./ccc_scripts/brewctl check

# 4. Bring up pgvector + sidecar + proxy + UI without crawling the repo into RAG
./ccc_scripts/brewctl up --no-index
#    or the wrapper (conda check, roster profile, then brewctl up --no-index):
#    ./ccc_scripts/cofiswarm-2-launch.sh --profile NAME   # a profile you created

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

## NPM scripts

| Script | What it does |
|---|---|
| `npm start` | React dev server on `:3000` |
| `npm run build` | Production React build |
| `npm run build:bin` | Build C++ coordinator + proxy into `dist/bin/` — the shipped build (`build_cpp_binaries.sh`) |
| `npm run build:bin:cmake` | Same binaries, same place, via CMake (`build_cpp_cmake.sh`) |
| `npm run stage:dist` | Stage web/config/python/launcher into `dist/` (`ccc_scripts/xxxxx/stage-dist.sh`) |
| `npm pack` | Ship the existing `dist/` build unchanged, refusing one that is stale, dirty or altered (`ccc_scripts/xxxxx/prepack.sh`). With no finished build, it stages one first |
| `npm test` | Run the component test suite once (no watch) |
| `npm run lint` | Lint the UI source with Oxlint; warnings fail |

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
- **Message pathways** — directed graph of who can send to whom. On
  Workspace Prompt it lives on the **Messages** tab. While a prompt streams,
  the speaking node lights and chips show live tokens; drag (or arrow keys
  on the separator) to resize the canvas.
- **Mode selector** — on Workspace Prompt: flat, pipeline, cascade, router,
  map_reduce, speculative, critic_debate, tree_of_thought, plus saved graphs.
- **Agent Execution Graph** — on Configure Agents: eight patterns, **🔗 Add Edge**,
  **+ Add Node**, and **Load graph… / 💾 Save… / Save As… / Delete**.
- **🧹 Clear KV cache** — on Live Statistics: free KV slots and restart MLX servers.
- **⟲ Prompt History** — reopen earlier sessions; **+ New Prompt** starts one.
- **Temperature** — per agent under **✎ Edit**; blank uses 0.8 (0.2 in Python
  modes). Stay in
  `0.10–0.25` for code; `0.40–0.70` only for open-ended brainstorming.
- **Send (➤) / Enter** — send the prompt under the active mode.
- **Code block toolbar** — edit, copy, open or save a code block in a reply.
- **?** — in-app help.

## Tips

- **5–7 agents is the sweet spot for coding swarms.** 12–16 agents risks VRAM /
  KV-token exhaustion — reserve large swarms for high-level exploration.
- **🧹 Clear KV cache and + New Prompt before every new major prompt.** The first
  prompt fills KV with context; a second unrelated prompt without clearing can
  leave agents reading contradictory instructions.
- **Temperature 0.10–0.25 for code.** Higher values cause agents to contradict
  each other or hallucinate new classes across a large parallel swarm.
- **Use `pipeline` for multi-step generation** (architect → programmer →
  reviewer) and `router` when only a subset of agents is relevant per prompt.
- **Use `cascade` for best-of-N.** Run agents in parallel then let the
  synthesizer pick the strongest parts of each response.
- **Save graphs for recurring workflows.** Once a drawn graph works, **💾 Save…**
  it on Configure Agents and pick it from **Load graph…** or the mode selector.
- **Tune `foreman` for router quality.** The foreman system prompt is the main
  lever on classification quality — edit
  it with **✎ Edit → Role / Prompt**.
- **Mix llama.cpp and MLX on Apple Silicon.** Set one agent's **Inference Backend**
  to MLX under **✎ Edit** to compare it against llama.cpp on the same prompt.

## Repository layout

The code is split into three standalone layers: presentation (`UI/`), compute
(`COMPUTE/`) and data (`DATA/`). A layer never imports another layer's internals.
The UI reaches the backend only over HTTP, through `UI/src/api/client.js`. Compute
code never opens a persisted file itself: it takes a data-layer repository as a
parameter, and only the entry point builds the default. Each layer has its own
local test suite. The rules live in `.claude/skills/{presentation,compute,data}-layer/SKILL.md`,
and `npm run lint` enforces them (oxlint for `UI/`, `ccc_scripts/check_layers.py` for
`COMPUTE/` and `DATA/`; `build-dist.sh` gates on both). The latest audit is in
`docs/architecture-audit.md`.

```
UI/                 PRESENTATION: React UI (Vite)
  ├─ index.html       App entry
  ├─ src/             App, components, hooks, layouts, themes, styles
  │   └─ api/         The only backend access: client.js facade, httpClient.js
  │                   (the one fetch), apiTypes.js response guards
  └─ public/          Static assets (coficube.png)
COMPUTE/            COMPUTE: swarm logic, no direct file persistence
  ├─ cpp/yyyyy/cpp_core/src/  C++ coordinator + proxy + modes (flat/pipeline/cascade/router)
  ├─ backends/        InferenceBackend ABC; mlx_lm.server wrapper with GET /kv
  └─ orchestration/
      ├─ manager.py     SwarmFactory: builds the swarm from the agents repository
      ├─ orchestrate/   Orchestrate sidecar (:3003), engine-agnostic
      ├─ modes/         Plugin modes: flat/pipeline/cascade/router + …
      ├─ lifecycle/     Process lifecycle (launch, shutdown, reap)
      ├─ telemetry/     Prometheus metrics (RAG timings and errors)
      └─ rag/           pgvector chunker / embedder / store / retrieve
DATA/               DATA: everything the stack persists, see DATA/README.md
  ├─ cari_store/      Python repositories (sessions, swarm-config, presets, agents,
  │                   agent logs, pidfiles, …): schema check + atomic write
  ├─ cpp/cari_store/  C++ repositories (header-only); paired ones stay in step with Python
  └─ config/
      ├─ coordinator.json      Coordinator, UI and RAG settings
      ├─ agents/*.json         One file per agent (13; built → swarm-config.json)
      ├─ rosters/              Roster profiles (placement overrides)
      ├─ stack-defaults.json   Ports, prefix, model dir (C++/shell copies are generated)
      └─ model-catalog.json    What the download scripts can fetch
TESTS/              Local-only tests, gitignored, never committed or shipped:
                    one standalone suite per layer (data, compute, presentation)
                    plus contract and tooling, run by TESTS/run.sh
third_party/        Bundled single headers (json.hpp, httplib.h), outside every layer
ccc_scripts/        Tooling, not a layer: build, launch, stop, dist
  ├─ brewctl              Unified Python CLI (check/launch/shutdown/up/down/rag)
  ├─ brewctl.py           Symlink to brewctl — do not resurrect a second copy
  ├─ bin/cofiswarm-desktop.mjs  npm CLI launcher (`cofiswarm-desktop`)
  ├─ check_layers.py      Layer-boundary lint for COMPUTE/ and DATA/
  ├─ yyyyy/native-sources.list  One list for bash + CMake coordinator/proxy sources
  ├─ yyyyy/build_cpp_binaries.sh  C++ shipped build (`npm run build:bin`, build-dist.sh)
  ├─ yyyyy/build_cpp_cmake.sh     Same build via CMake (`npm run build:bin:cmake`)
  ├─ build_swarm_config.py  Merge DATA/config/agents/*.json → swarm-config.json
  └─ rag-docker-compose.sh  pgvector stack wrapper (up/down/psql/nuke/…)
ccc_docker/         pgvector (RAG), production UI image, scanner images
licensing/ legal/   Signing tooling; LICENSE-SERVER.md (Cofiswarm Server only)
licensing-server/   Stripe licence backend, split the same way: store.mjs/artifacts.mjs
                    (data), licenses.mjs (compute), app.mjs (presentation),
                    server.mjs (the entry point that wires them)
vite.config.mjs     UI build, dev server and Vitest config (app root is UI/)
.oxlintrc.json      UI lint rules, including the layer boundary
swarm-config.json   Generated merged agent config (gitignored)
docs/               Documentation
  ├─ HELP.md        Quick-reference: controls, modes, agents, issues
  ├─ CAPABILITIES.md  Full API, SSE events, env vars, internals reference
  ├─ architecture-audit.md  Layer audit: checks, wiring, exemptions
  ├─ rag-history-only.md  brewctl rag export for OpenHands
  └─ xxxxx/         SETUP.md (prerequisites/build) + USER_MANUAL.md (usage guide)
```

### brewctl quickstart

```bash
# List running llama-server processes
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

# Index a directory (one path per run; off without RAG_ALLOW_FILE_INGEST=1)
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./COMPUTE/cpp/yyyyy/cpp_core
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./COMPUTE/orchestration

# Query the index
./ccc_scripts/brewctl rag query "kv router"
./ccc_scripts/brewctl rag query "session management" -k 5

# Export one session's agent notes as Markdown (read-only)
./ccc_scripts/brewctl rag export <session> -o notes.md
```

`ccc_scripts/rag-docker-compose.sh` wraps the pgvector stack with subcommands:
`up`, `down`, `restart`, `logs`, `status`, `wait` (blocks until `pg_isready`),
`psql` (shell into `matrix_rag`), and `nuke` (down + volume wipe).
Auto-detects `docker compose` vs legacy `docker-compose`.

Conda env: `conda env update -n vllm-env -f environment.yml`.

### Coordinator RAG hook (opt-in)

When `swarm-config.json` carries a top-level `"rag"` block with `"enabled": true`,
the C++ coordinator injects retrieved context into every dispatch:

1. Embeds the prompt with the same embedder the sidecar indexes with:
   `RAG_INGEST_EMBEDDER`, else `rag.embedder`, else `mlx` on macOS and `llama` on
   Linux (`rag_config.cpp`). `hash` runs in the
   coordinator (`COMPUTE/cpp/yyyyy/cpp_core/src/rag_embed.cpp`, byte-matched against
   `COMPUTE/orchestration/rag/embed.py:HashEmbedder`); `mlx`, `bge` and `llama` call
   the RAG sidecar's `/embed`, so the query is embedded by the same embedder that
   indexed the corpus (`rag_client.cpp`).
2. Runs a cosine-distance ANN query against the `chunks` table in pgvector.
3. Prepends a `<context source="rag">…</context>` block to the prompt before
   mode dispatch.

Hit metadata appears under `meta.rag` in the response envelope. Override the
DSN with `RAG_DSN=postgresql://...`, and the sidecar's embed URL with
`rag.embed_url` (default: the sidecar's `/embed`; under `brewctl`, `RAG_EMBED_URL`
also works).

**Per-agent targeting:** set `"use_rag": true` on individual agents in
`swarm-config.json` to inject RAG context only for those roles.

**Request-level override:**

```json
POST /api/architect { "prompt": "...", "use_rag": true, "rag_top_k": 5 }
```

**Config shape:**

```json
"rag": { "enabled": true, "top_k": 3, "min_score": 1.0 }
```

`embedder` is optional: left out, it is `mlx` on macOS and `llama` on Linux, which is
what the sidecar indexes with. Set it only together with the sidecar's.

`min_score` is a **cosine distance ceiling** — a hit is kept when
`distance <= min_score` (0 = identical, 1 = orthogonal, 2 = opposite).

| Embedder | Recommended `min_score` | Notes |
|---|---|---|
| `hash` (tests only) | `1.0` (no filter) | Distances cluster near 1.0 — anything stricter drops every hit. |
| `mlx` / `bge` / `llama` (semantic) | `~0.6` | True neighbors land at 0.1–0.5; noise at 0.8+. Tighten per-prompt via the UI slider. |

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
| `GET  /api/graphs` · `GET/PUT/DELETE /api/graphs/<name>` | Saved execution graphs. Body `{base_mode?, nodes, edges, rounds?, route?, router?, max_select?}`; a bad body is a 400 naming the problem. A named graph registers as its own mode. |
| `PUT  /api/agents/<name>/prompt {system_prompt}` | Live system-prompt edit; clears response cache; persists to active + source config. |
| `GET  /api/health/agents` | Per-agent circuit-breaker snapshot. |
| `GET  /api/pressure` | Per-port KV / queue pressure. |
| `POST /api/architect {prompt, temperature?, use_rag?, rag_top_k?, session_id?}` | Dispatch under active mode → `{mode, agents, final, meta}`. |
| `POST /api/architect/stream {prompt, temperature?, session_id?}` | SSE dispatch. `temperature` is 0–2 and applies to every agent in the run; omitted or null leaves each agent's own. Events: `session`, `token`, `agent_done`, `stage` (pipeline, graph), `selected` (router), `route` and `graph_stop` (graph), `synthesis_start` (cascade/pipeline/graph), `metrics`, `done`. |
| `POST /api/clear-cache` | Clear all KV slots and reset MLX session state. |

### Persistence model

| What | Where | Lifetime |
|---|---|---|
| Per-mode rosters, presets | Active config (`--config <path>`, default `~/.matrix/run/matrix-active-config.json`) | Survives coordinator restart. |
| Per-mode rosters, presets (durable) | Source config (`MATRIX_SOURCE_CONFIG=<path>`, e.g. `swarm-config.json`) | Survives UI redeploy — `proxy_configure` reads `coordinator.modes` + `coordinator.presets` from source on each deploy. |
| Agent system prompts | Both active + source config on every `PUT /api/agents/<name>/prompt` | Immediate + durable when `MATRIX_SOURCE_CONFIG` is set. |
| Agent edits from the UI | Browser draft until **Launch**, then `agents` in the source config via `PUT /api/roster` | Survive a restart. `build_swarm_config.py` overwrites them. |
| Conversation sessions | `sessions.json` in the project root | Persists across restarts; **+ New Prompt** starts a new session. |
| Response cache | In-memory; off unless `coordinator.cache.enabled` (`ttl_secs`, `max_entries`) | Cleared on coordinator restart and by any agent prompt edit. |
| RAG index | pgvector `chunks` table (Docker container) | Persists across restarts; re-index with `brewctl rag index`. |

Set `MATRIX_SOURCE_CONFIG` to make mode/preset/prompt edits survive a UI redeploy:

```bash
export MATRIX_SOURCE_CONFIG=/path/to/swarm-config.json
python3 ccc_scripts/brewctl launch
```

## Tests

Tests are local-only: they are gitignored, never committed, pushed, or shipped in
`dist/`. Run them from your own checkout.

## Documentation

- **[Benchmarks](#benchmarks)** — M3 Max (Metal) and Ubuntu x64 (no GPU) llama.cpp engine and coordinator-mode measurements.
- **[INSTALL.md](INSTALL.md)** — step-by-step install for a new machine (tarball end-user + from-source dev paths).
- **[docs/install-npm-macos.md](docs/install-npm-macos.md)** — install and run `cofiswarm-desktop` with npm on Apple Silicon macOS.
- **[docs/xxxxx/SETUP.md](docs/xxxxx/SETUP.md)** — prerequisites, build steps, model paths, first-run walkthrough, and troubleshooting.
- **[docs/HELP.md](docs/HELP.md)** — quick-reference: UI controls, modes, agent roles, common issues.
- **[docs/xxxxx/USER_MANUAL.md](docs/xxxxx/USER_MANUAL.md)** — end-to-end usage guide: configuring swarms, orchestration modes, conversation threads, presets, RAG, layouts, metrics, resilience, and best practices.
- **[docs/rag-history-only.md](docs/rag-history-only.md)** — `brewctl rag export` of one session as Markdown.
- **[docs/CAPABILITIES.md](docs/CAPABILITIES.md)** — full API reference: every endpoint, SSE event taxonomy, env vars, circuit breaker constants, MLX coordinator, session management, layouts, and RAG internals.
- **In-app help (?)** — quick-start, UI controls, agent roles, and tips without leaving the browser.

## License

Cofiswarm Desktop is licensed under the [Apache License 2.0](LICENSE.md).
© 2026 Coficube (Bret Kuhne). See [NOTICE](NOTICE). Bundled third-party components
(e.g. cpp-httplib, nlohmann/json) remain under their own MIT licenses.

Cofiswarm Server is a separate product under its own terms:
[legal/LICENSE-SERVER.md](legal/LICENSE-SERVER.md).

> **Note:** the licence terms above are unchanged, but the runtime **no longer
> enforces** them — the key check was removed from `cofiswarm-desktop.mjs`, so the stack
> starts without activation and `cofiswarm-desktop activate` is now a no-op. The signing and
> verification tooling (`licensing/`, `licensing-server/`) is still present and
> functional; nothing re-enables the gate on its own.
