# Matrix Swarm — Help Reference

Quick answers to common questions. For full detail see [SETUP.md](../SETUP.md), `README.md`, and [CAPABILITIES.md](CAPABILITIES.md).

---

## Getting started in 60 seconds

```bash
# 1. Build C++ binaries (first time only)
npm run build:bin            # wraps ccc_scripts/yyyyy/build_cpp_binaries.sh

# 2. Pre-flight check
python3 ccc_scripts/brewctl check

# 3. Launch proxy + UI
python3 ccc_scripts/brewctl launch

# 4. Open http://localhost:3000
#    CONFIGURE → pick engine + agents → LAUNCH SWARM → wait for ONLINE
#    Type a prompt → BROADCAST (Cmd+Enter)
```

---

## UI controls

| Control | What it does |
|---|---|
| **ONLINE / OFFLINE** | Coordinator status. OFFLINE (red, blinking) means no swarm is deployed — open CONFIGURE and LAUNCH SWARM first. |
| **MODE dropdown** | Orchestration strategy: flat / pipeline / cascade / router. |
| **CONFIGURE** | Open swarm panel. Choose engine, agents, models; edit system prompts (✏️); click LAUNCH SWARM. |
| **PER-MODE ROSTER** | (Inside CONFIGURE.) Which agents participate per mode; pipeline order; synthesizer; max_select for router. |
| **PRESETS** | Save mode + roster bundle under a name; apply in one click. |
| **CLEAR KV** | Wipe KV cache on llama agents, restart MLX servers, and reset conversation session state. Do this before every new major prompt. |
| **Autotune** | (Inside CONFIGURE.) Automatically trims each agent's context window (never swaps models) to bring the roster under the projected RAM/OOM budget (~0.78 of memory). If model weights alone exceed the budget it advises dropping agents or picking smaller models instead. |
| **Agent Execution Graph** | Draggable DAG editor. Draw edges between agent nodes to define a custom topology; each saved graph becomes its own selectable coordinator mode (`GET/PUT/DELETE /api/graphs`). Generalizes the four built-in modes. |
| **MONITOR** | Live health popout: KV-cache status + per-port pressure gauge, **Unified Memory** gauge (host memory; works on any build), MLX per-port Q/W/D pressure, Clear KV, and opt-in RSS feeds. RSS needs `coordinator.rss.enabled` (events only on the in-process MLX build). |
| **HISTORY (N)** | Last 10 broadcasts; click any to reload prompt + responses. |
| **Temperature** | Per-agent, set with the ✏️ edit-agent modal (float 0–2; leave blank to use the model default). Keep 0.10–0.25 for code; 0.40–0.70 for brainstorming. |
| **BROADCAST / Cmd+Enter** | Send prompt under active mode. |
| **ConversationThread** | Collapsible panel showing the multi-turn session history. Sessions auto-continue after the first BROADCAST. |
| **Layout** | The go-forward UI is the **Coordinator** wizard (`ccc_ui/src/layouts/coordinator/`) — Quick Start, tabbed Orchestration, Configure overlay, and the Agent Execution Graph. The older Brew/SwarmForge layouts are retired. |
| **RUN METRICS** | Per-agent ms + token bars below FINAL ANSWER. |
| **⤢ on a card** | Open that agent's full response in a CodeMirror editor. |
| **SAVE CODE** | Export all code blocks to a timestamped file. |

---

## Orchestration modes

| Mode | Behaviour | When to use |
|---|---|---|
| `flat` | Broadcast to every deployed agent in parallel; no reducer. | Cross-reference different roles on the same question. |
| `pipeline` | Sequential chain; each agent gets the previous output. Optional synthesizer consolidates. | Architect → programmer → reviewer workflows. |
| `cascade` | Parallel broadcast + synthesizer reduces all answers into one. | Best answer from N models with a coherent final response. |
| `router` | Classifier (foreman) picks ≤ `max_select` agents from the roster; load-aware. | Save tokens when only a subset of agents is relevant. |
| `map_reduce` · `speculative` · `critic_debate` · `tree_of_thought` | **Python** orchestration modes (shown with a `python` badge). Run in the orchestrate sidecar (`:3003`); pick roles in the prompt-bar controls. | Chunked map→reduce, drafter/verifier, generator/critic, and branch/score/prune workflows. |
| **Custom graph** | Any topology you draw in the Agent Execution Graph is saved as its own selectable mode via `/api/graphs`. | Bespoke DAGs / bounded-iteration cycles beyond the built-ins. |

---

## Agent roles

| Agent | Speciality |
|---|---|
| `architect` | System design, ASCII UML, component diagrams |
| `foreman` | Planning, role assignment; classifier in router mode |
| `programmer` | Full production-ready code (4096 token output) |
| `specialist` | C++/Go, performance, memory, concurrency |
| `security` | OWASP top 10, vulnerability analysis |
| `api` | REST/GraphQL design, OpenAPI specs |
| `database` | Schemas, queries, indexing, SQL/NoSQL |
| `frontend` | React, CSS, accessibility, UX patterns |
| `reviewer` | Bugs, code smells, anti-patterns |
| `tester` | Unit tests, integration tests, edge cases |
| `optimizer` | CPU/memory/IO bottlenecks, algorithms |
| `debugger` | Root cause analysis, targeted fixes |
| `devops` | CI/CD, containers, infrastructure-as-code |
| `scout` | Codebase analysis, module boundaries |
| `synthesis` | Execution roadmaps, risk analysis |
| `documenter` | API docs, READMEs, inline comments |

---

## Inference engines

| Engine | Notes |
|---|---|
| **LLAMA** | `llama-server` from llama.cpp. Loads `.gguf` files. `--parallel N` shares one process across same-model agents. |
| **MLX** | `mlx_lm.server` on Apple Silicon (Metal). Loads model directories. Requests serialise per server. |
| **vLLM** | OpenAI-compatible endpoint. Default is a single shared Docker Model Runner at `http://127.0.0.1:12434/v1` (`ccc_docker/docker-vllm-config.json`); a standalone `vllm serve` on `:8080` is also supported via `models-config.toml`. See [SETUP.md](../SETUP.md). |
| **Mixed** | Any combination — LLAMA and MLX agents can coexist in one swarm. MLX traffic routes to port 3003 (Python coordinator). |

---

## Common issues

| Issue | Fix |
|---|---|
| UI shows OFFLINE | Click CONFIGURE → LAUNCH SWARM. Check `logs/coordinator.log` if it fails. |
| Agents seem stuck / contradicting | Click CLEAR KV to reset inference state and conversation session. |
| Session not continuing | CLEAR KV was clicked (resets sessions) — BROADCAST again to start a new session. |
| Only one agent responds in router mode | `foreman` system prompt may need tuning — edit it with ✏️ in CONFIGURE. |
| Pipeline output is garbage after stage 2 | A stage failed; check `meta.errors[]` in the API response. The coordinator skips the bad stage automatically. |
| MLX server not starting | Ensure `mlx_lm` is installed (`pip install mlx-lm`) and `MATRIX_MLX_PYTHON` points to the right interpreter. |
| RAG returns no results | Check `bash ccc_scripts/rag-docker-compose.sh status`; re-index with `python3 ccc_scripts/brewctl rag index . --embedder hash --force`. |
| Out of VRAM / KV overflow | Reduce active agents to 5–7. Click CLEAR KV between prompts. Try **Autotune** in CONFIGURE to fit the roster to memory. |
| RAM stays high after shutdown / reconfigure | Orphaned `llama-server` processes can keep model weights resident. Run `python3 ccc_scripts/brewctl reap` (add `--dry-run` to preview) — it kills generation servers no live agent uses and spares embeddings servers. |
| Cascade taking too long | A slow/runaway proposer is holding the synthesis barrier. Lower `MATRIX_CASCADE_AGENT_DEADLINE_SECS` (default 90s) in `ccc_scripts/matrix-env.sh` and relaunch. |

---

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Cmd+Enter` | BROADCAST |
| `Shift+Enter` | Insert newline in prompt box |
| `⌘/Ctrl+Enter` | Validate (standalone config editor) |
| `⌘/Ctrl+S` | Download config when valid; re-validate otherwise (standalone editor) |
| `⌘/Ctrl+G` | Go to line (standalone editor) |
| `⌘/Ctrl+F` | Find (standalone editor) |
| `⌘/Ctrl+Z` / `⌘/Ctrl+Shift+Z` | Undo / redo (standalone editor) |

---

## Further reading

- **[SETUP.md](../SETUP.md)** — installation and first-run walkthrough (macOS / Linux, incl. vLLM).
- **[CAPABILITIES.md](CAPABILITIES.md)** — full API, event taxonomy, env vars, and internals reference.
- **[../README.md](../README.md)** — project overview, feature list, and repo layout.
- **[../LICENSE.md](../LICENSE.md)** — licensing (proprietary commercial; Desktop / Server agreements).
