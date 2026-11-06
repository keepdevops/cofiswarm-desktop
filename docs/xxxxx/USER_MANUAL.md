# CofiSwarm User Manual

End-to-end guide covering daily use, advanced workflows, and configuration.

---

## Table of contents

1. [First launch](#1-first-launch)
2. [Configuring a swarm](#2-configuring-a-swarm)
3. [Sending prompts](#3-sending-prompts)
4. [Reading results](#4-reading-results)
5. [Orchestration modes](#5-orchestration-modes)
6. [Sessions](#6-sessions)
7. [Saved graphs](#7-saved-graphs)
8. [Editing agents](#8-editing-agents)
9. [RAG (context injection)](#9-rag-context-injection)
10. [Screens and panels](#10-screens-and-panels)
11. [Per-run metrics](#11-per-run-metrics)
12. [Circuit breaker and resilience](#12-circuit-breaker-and-resilience)
13. [Swarm config editor (standalone)](#13-swarm-config-editor-standalone)
14. [Saving results](#14-saving-results)
15. [Tips and best practices](#15-tips-and-best-practices)

---

## 1. First launch

```bash
npm run build:bin                     # one-time C++ build
./ccc_scripts/brewctl check           # list running llama-server processes
./ccc_scripts/cofiswarm-2-launch.sh   # start the stack
```

Open `http://localhost:3000`. See [SETUP.md](SETUP.md) for full prerequisites and troubleshooting.

---

## 2. Configuring a swarm

Start on the **Configure Agents** screen.

### 2.1 Choose an inference engine

Under **Stack engine**, pick the engine for the roster:

- **llama.cpp (llama-server)** — `.gguf` model files. Same-model agents share one `llama-server` process via `--parallel N`.
- **vLLM** — Linux/CUDA, from the `matrix-vllm` conda env. Cannot share a GPU with llama.cpp.
- **MLX** — Apple Silicon. Model directories, not single files. Runs via the Python MLX coordinator on port 3003. Requests serialise per server.

To mix engines, set **Inference Backend** per agent under **✎ Edit**. The proxy routes each agent to the correct backend.

### 2.2 Select agents

Under **Agents in Workspace**, use **+ Add Agent**, **✎ Edit** and **🗑**. 5–7 agents is the sweet spot for coding prompts. Larger swarms are valid for broad exploration but risk VRAM exhaustion. If the roster is over budget, click **⚡ Auto-tune to fit budget**.

### 2.3 Override models per agent

Click **✎ Edit** and choose a **Model**. Click **↻ Refresh Models** if a new model is missing.

### 2.4 Pick a pattern

Under **🕸 Agent Execution Graph**, pick a pattern, then adjust it with **🔗 Add Edge** and **+ Add Node**. See [section 5](#5-orchestration-modes).

### 2.5 Launch

Click **Workspace Prompt →**, then **🚀 Launch Agent Swarm**. The proxy starts one model server per unique model, groups same-model agents together, then boots the C++ coordinator. Wait for the **LIVE** pill or the **Swarm online** toast.

---

## 3. Sending prompts

### 3.1 Select a mode

Use the mode selector on **Workspace Prompt**. See [section 5](#5-orchestration-modes) for mode details.

### 3.2 Set temperature

Temperature is per agent: **✎ Edit → Temperature**. Leave it blank to use the model default. For engineering work stay in `0.10–0.25`. Use `0.40–0.70` only for open-ended brainstorming. Higher values cause agents to contradict each other across a large swarm.

### 3.3 Send

Type in the composer ("Ask the coordinator team anything…") and press `Enter` or click Send (➤). The prompt is dispatched according to the active mode.

### 3.4 Clear KV cache

On **📊 Live Statistics**, click **🧹 Clear KV cache** before a new major topic. The first prompt fills each agent's KV cache with context; a second unrelated prompt without clearing can leave agents reading contradictory instructions.

It erases llama.cpp KV slots and restarts MLX servers. It does not start a new session; **+ New Prompt** does.

---

## 4. Reading results

### 4.1 Message pathways

The graph shows who can send to whom. While a prompt runs, the speaking agent lights and chips show its newest tokens. Use `−`, `+` and `Fit` to zoom, and `⧉` to detach the panel.

### 4.2 Coordinator Team

Replies stream into **Prompt Session** under **Coordinator Team**. For modes with a synthesizer (cascade, pipeline with a synthesizer set), the consolidated output appears here.

### 4.3 Code blocks

Code in a reply lands in a CodeMirror editor with syntax highlighting and buttons to edit, copy, open and save it.

### 4.4 Prompt History

Click **⟲ Prompt History** to reopen an earlier session.

---

## 5. Orchestration modes

### flat

Broadcasts the prompt to **every deployed agent** in parallel. The per-mode roster does not apply — flat always uses the full swarm. No reducer: `final` is null, each agent's response stands alone.

Best for: cross-referencing different roles on the same question.

### pipeline

Sequential chain. The roster order determines execution order. Each agent receives the previous agent's output as additional context via the stage prompt:

```
Original user request: <<<{prompt}>>>
Previous step ({agent}) produced: <<<{output}>>>
Continue the pipeline.
```

If a **synthesizer** is set, it runs once at the end with all stage outputs and produces the `final` answer. Otherwise the last stage's output is final.

Failed stages are recorded in `meta.errors[]` and the chain continues from the last good output instead of propagating the error downstream.

Best for: architect → programmer → reviewer chains; multi-step generation + review.

### cascade

Parallel broadcast (like flat) to all roster agents, then a mandatory **synthesizer** reduces every response into one consolidated `final` answer. Failed agents are excluded from the synthesizer's input.

Best for: mixture-of-agents — get diverse parallel answers plus a single coherent synthesis.

### router

A **classifier agent** (foreman by default) inspects the prompt and picks up to `max_select` agents from the per-mode roster. The classifier prompt includes a live **Current load** hint built from KV-cache pressure so the foreman can prefer less-loaded agents.

The `selected` SSE event fires before the chosen agents start, carrying `{classifier, agents[]}`.

Best for: saving tokens when only a subset of agents is relevant per prompt.

### map_reduce, speculative, critic_debate, tree_of_thought

These run in the orchestrate sidecar (`:3003`). Pick the roles beside the mode selector; with no pick they use roster order.

- `map_reduce` splits the prompt into chunks, maps them across agents and synthesizes the findings.
- `speculative` has a **Drafter** propose and a **Verifier** confirm or correct.
- `critic_debate` has a **Generator** propose and a **Critic** review, until SHIP or max rounds.
- `tree_of_thought` has a **Generator** branch candidates and a **Scorer** score and prune them.

### Patterns and saved graphs

A pattern on **Configure Agents** draws a starting graph and maps to one of the built-in modes:

| Pattern | Mode |
|---|---|
| Orchestrator, Hierarchical, Debate / Adversarial | `cascade` |
| Fan-Out / Map-Reduce, Parallel Swarm | `flat` |
| Sequential Pipeline, Reflective Loop | `pipeline` |
| Router | `router` |

A saved graph runs its own topology and appears in the mode selector.

---

## 6. Sessions

Cofiswarm supports multi-turn conversations.

- After the first prompt, later prompts continue the same session.
- The **Prompt Session** panel shows the turns of the current session.
- **⟲ Prompt History** reopens an earlier session.
- **+ New Prompt** starts a fresh session.
- Sessions are identified by `session_id` and persisted in `sessions.json`.
- The streaming route emits a `session` SSE event with `{session_id}` before the first token.

---

## 7. Saved graphs

On **Configure Agents**, under the **Agent Execution Graph**:

- **💾 Save…** and **Save As…** save the drawn graph under a name. A saved graph also appears in the mode selector.
- **Load graph…** loads a saved graph.
- **Delete** removes the loaded graph.

Mode presets (mode, roster, synthesizer, max_select) are a separate feature with no UI panel. API: `GET/PUT/DELETE /api/presets/<name>`, `POST /api/presets/<name>/apply`.

---

## 8. Editing agents

Click **✎ Edit** on an agent under **Agents in Workspace**. The **Edit Agent** dialog has **Agent Name**, **Model**, **Context (tokens)**, **Temperature**, **Role / Prompt** and **Inference Backend**. Click **Save Changes**, then launch again to apply them.

**Role / Prompt** sets the system prompt of an agent you add. A stock agent keeps its own definition. To change one, edit `ccc_config/agents/<name>.json` or call the API, which updates the prompt in memory, rewrites the active and source config files, and clears the response cache. The most impactful prompt to tune is `foreman`, which directly controls router mode quality.

API: `PUT /api/agents/<name>/prompt {system_prompt}`.

---

## 9. RAG (context injection)

When RAG is enabled and the pgvector container is running, the coordinator retrieves relevant chunks from the indexed codebase and prepends them to the prompt before dispatch.

### Indexing

```bash
# Start pgvector
bash ccc_scripts/rag-docker-compose.sh up

# Index a directory (one path per run; off without RAG_ALLOW_FILE_INGEST=1)
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./ccc_code/cpp/yyyyy/cpp_core --embedder hash
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./ccc_inf/orchestration --embedder hash

# Query the index
./ccc_scripts/brewctl rag query "kv router" -k 5 --embedder hash
```

Filesystem indexing is off by default, which keeps application source out of the vector store. `rag index` and
`brewctl up --index-path DIR` both need `RAG_ALLOW_FILE_INGEST=1`, and exit with an error without it. A plain
`brewctl up` indexes nothing. Override the DSN with `RAG_DSN=postgresql://...`.

### Enable in config

```json
"rag": { "enabled": true, "top_k": 3, "min_score": 1.0, "embedder": "hash" }
```

`min_score` is a cosine distance ceiling (0 = identical, 1 = orthogonal). Use `1.0` (no filter) for the `hash` embedder; `~0.6` for semantic embedders.

### Request-level toggle

```json
POST /api/architect { "prompt": "...", "use_rag": true, "rag_top_k": 5 }
```

### Per-agent targeting

Set `"use_rag": true` on individual agents in `swarm-config.json` to inject RAG context only for specific roles (e.g. inject codebase context for `programmer` but not `architect`).

### Managing the index

There is no RAG panel in the UI. Use `brewctl rag`: `sources` lists what is indexed, `health` checks pgvector, and `query` tests retrieval.

Hit metadata appears in `meta.rag` in the response envelope.

---

## 10. Screens and panels

The UI has one layout and two screens. `?layout=coordinator` and `?layout=default` both open it.

### Configure Agents

| Panel | Controls |
|-------|----------|
| Title row | **Workspace Prompt →** |
| Stack engine | `llama.cpp (llama-server)` · `vLLM` · `MLX` |
| Budget | **⚡ Auto-tune to fit budget** · **↺ Restore defaults** |
| Memory by model group | Memory per model server |
| KV cache by slot | KV use per slot |
| Agents in Workspace | **+ Add Agent** · **✎ Edit** · **🗑** |
| 🕸 Agent Execution Graph | Eight patterns · **🔗 Add Edge** · **+ Add Node** · **↺ Reset to Pattern** · **⤺ Restore Defaults** · **↻ Refresh Models** |
| Saved graphs | **Load graph…** · **💾 Save…** · **Save As…** · **Delete** |

### Workspace Prompt

| Panel | Controls |
|-------|----------|
| Title row | **LIVE / OFFLINE** · **← Configure Agents** |
| Mode | Mode selector, with role pickers for Python modes |
| Actions | **⟲ Prompt History** · **🚀 Launch Agent Swarm** · **⏹ Shutdown Agent Swarm** · **+ New Prompt** |
| 💬 Session tab | **Prompt Session** · **Message pathways** (`−` `+` `Fit` `⟲` `⧉`) · **Coordinator Team** replies · composer with Send (➤) |
| 📊 Live Statistics tab | Auto-tune table · **Memory by model group** · **KV cache by slot** · **Active Agents** (**💾 Save to file**, **🧹 Clear KV cache**) |

The header has **?** for help and **☾** for the theme. Dialogs close on Escape.

---

## 11. Per-run metrics

Every dispatch response carries:

```json
"meta": {
  "wall_ms": 4231.7,
  "timings": {
    "architect":  { "calls": 1, "total_ms": 1820, "completion_tokens": 412 },
    "programmer": { "calls": 1, "total_ms": 2104, "completion_tokens": 538 }
  }
}
```

No UI panel shows this yet. The streaming endpoint emits the same payload as a final `metrics` SSE event before `done`.

Cached responses show zero ms (the cache short-circuits before timing). Token counts in streaming mode are word-counts (~25–40% off from a true tokenizer count) — use them for relative comparison, not absolute budgeting.

---

## 12. Circuit breaker and resilience

### Circuit breaker

Each agent has its own failure tracker. After **3 failures within 60 s** the breaker opens and that agent is excluded from dispatch for a **30 s cooldown**. Then it goes half-open: the next call re-probes (success closes the breaker; failure re-opens it).

- They are listed in `meta.excluded_unhealthy[]` in the response envelope.
- Snapshot: `GET /api/health/agents`.

### Retry

One automatic retry (250 ms backoff) on transient HTTP failures: 5xx, empty 200 body, connect timeout, read timeout. 4xx errors never retry.

### Pipeline skip-with-warning

A failed pipeline stage is recorded in `meta.errors[]` and the chain continues from the last good output. The downstream stage never sees the error message.

### Cascade safety

Failed cascade agents are excluded from the synthesizer's input and recorded in `meta.errors[]`. The synthesizer always receives only successful outputs.

---

## 13. Swarm config editor (standalone)

A guardrailed editor for `swarm-config.json` outside the main UI:

```bash
bash ccc_scripts/open-swarmconfig-editor.sh
```

**Validation enforced before export:** strict JSON + schema checks, unique/safe agent names, duplicate backend+port collision detection, model/path guardrails (blocks `..`, shell metacharacters). Export is disabled until all blocking errors are resolved. Downloaded file is saved as `swarm-config.validated.json`.

**Editing features:** format/minify, copy all / copy validated, drag-and-drop JSON, find/replace, word wrap, font size, light/dark theme, session restore via `localStorage`, undo/redo, JSON merge (agents by name; coordinator/ui deep-merge), agent rename across all roster lists, browser-side presets, path check via File System Access API, agent sidebar jump links, collapsible schema cheat sheet.

**Keyboard shortcuts:**

| Shortcut | Action |
|---|---|
| **⌘/Ctrl+Enter** | Validate |
| **⌘/Ctrl+S** | Download when valid; re-validate otherwise |
| **⌘/Ctrl+G** | Go to line |
| **⌘/Ctrl+F** | Find |
| **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z** | Undo / redo |

---

## 14. Saving results

- **Code block toolbar** — each code block in a reply has buttons to edit, copy, open and save it.
- **💾 Save to file** — on Live Statistics, downloads a JSON snapshot of the current cache usage.

---

## 15. Tips and best practices

**5–7 agents is the sweet spot.** Large swarms (12–16) risk VRAM exhaustion and KV token overflow. Use large swarms only for high-level exploration prompts.

**🧹 Clear KV cache and + New Prompt before every new major prompt.** Stale KV cache causes agents to reference earlier unrelated context.

**Temperature 0.10–0.25 for code.** Higher values cause agents to contradict each other across parallel responses. Reserve 0.40–0.70 for brainstorming.

**Tune foreman for router mode.** The foreman system prompt is the main lever on classification quality. Edit `ccc_config/agents/foreman.json`, or use `PUT /api/agents/foreman/prompt`.

**Use pipeline for multi-step generation.** architect → programmer → reviewer is the canonical chain. A synthesizer on the last stage gives a clean final answer.

**Use cascade for best-of-N.** Run 4–6 agents in parallel and let the synthesizer pick the strongest parts of each response.

**Save graphs for recurring workflows.** Once a drawn graph works, **💾 Save…** it and pick it from **Load graph…** or the mode selector.

**Mix llama.cpp and MLX on Apple Silicon.** Set one agent's **Inference Backend** to MLX under **✎ Edit** to compare it against llama.cpp on the same prompt. MLX often produces code faster per-token on M-series hardware.

