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
9. [Screens and panels](#9-screens-and-panels)
10. [Saving results](#10-saving-results)
11. [Tips and best practices](#11-tips-and-best-practices)

RAG, per-run metrics, resilience and the config editor are in the [advanced manual](USER_MANUAL_ADVANCED.md).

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

Switching engine keeps each agent's model, so pick models that engine can load under **✎ Edit**. A model it can't load, such as a `.gguf` on vLLM, fails at launch with an error.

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

### 3.2 Temperature

A prompt from Workspace Prompt samples at **0.7**. That value goes out with the prompt and applies to every agent for that run.

**✎ Edit → Temperature** is each agent's own setting. It is used when a request leaves `temperature` out, or sends null. Leave it blank for 0.8 (0.2 in Python modes). Zero is a real setting.

The stream accepts `temperature` from 0 to 2. A number outside that range is refused. History stores the temperature the request named, and stores 0.7 when the field was left out.

### 3.3 Send

Type in the composer ("Ask the coordinator team anything…") and press `Enter` or click Send (➤). The prompt is dispatched according to the active mode.

### 3.4 Save, recall and lessons

Under the composer:

- **Save answers** is on. Each answer can be recalled later.
- **Recall past answers** is off. Turn it on to add matching saved answers to the next prompt.
- **Use lessons** is off. A lesson is a short note from a run you marked 👍. Turn it on to add matching lessons.
- **Lessons…** lists the saved lessons.
- **👍 / 👎** under a saved reply marks it a good or bad answer. Click the marked one again to clear it. Only a 👍 from you can become a lesson, and clearing it or editing the answer removes that lesson.

### 3.5 Clear KV cache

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
- `critic_debate` has a **Generator** propose and a **Critic** review, until the critic replies only SHIP, or max rounds.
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

### Stopping a loop early

A graph with a loop replays up to **↻ Rounds** times. To make it stop early:

- Tell the critic, in its system prompt, to reply with only SHIP when the work is good, or REWRITE and the reasons when it is not.
- A loop whose critics all answer in prose runs every round. So does "SHIP, but fix X". One SHIP per loop is enough, unless someone replies REWRITE.
- SHIP counts only from an agent that was shown, that round, the work of another agent in the same loop. Work from outside the loop does not count. A critic that runs first in its loop cannot accept anything in round 1, and an empty answer cannot be accepted.
- Each separate loop needs its own SHIP. A REWRITE in any loop keeps all of them going.
- An agent after the critic still runs that round, so the final answer can differ from the text the critic accepted.

---

## 6. Sessions

Cofiswarm supports multi-turn conversations.

- After the first prompt, later prompts continue the same session.
- The **Prompt Session** panel shows the turns of the current session.
- **⟲ Prompt History** reopens an earlier session.
- **+ New Prompt** starts a fresh session. A running prompt is stopped.
- Sessions are identified by `session_id` and persisted in `sessions.json`.
- The streaming route emits a `session` SSE event with `{session_id, run_id}` once the run is recorded, just before `done`.
- If you stop the first prompt of a new session, the UI does not learn that session's id (the `session` event never arrives), so your next prompt starts a new session instead of continuing it. The stopped run still appears in **Prompt History**. Stopping a later prompt does not do this: the next prompt continues the session.

---

## 7. Saved graphs

On **Configure Agents**, under the **Agent Execution Graph**:

- **💾 Save…** and **Save As…** save the drawn graph under a name. A saved graph also appears in the mode selector.
- **Load graph…** loads a saved graph.
- **Delete** removes the loaded graph.

Mode presets (mode, roster, synthesizer, max_select) are a separate feature with no UI panel. API: `GET/PUT/DELETE /api/presets/<name>`, `POST /api/presets/<name>/apply`.

---

## 8. Editing agents

Click **✎ Edit** on an agent under **Agents in Workspace**. The **Edit Agent** dialog has **Agent Name**, **Model**, **Context (tokens)**, **Temperature**, **Description**, **Role / Prompt** and **Inference Backend**.

**Save Changes** keeps the edit in this browser, so a reload does not lose it, and shows *N agent edits pending. Launch to apply.* Agents keep running their old settings until you click **🚀 Launch Agent Swarm**, which also works on a running swarm when edits are pending. A successful Launch saves the roster to `swarm-config.json`, so it survives a restart. That includes any contexts Auto-tune reduced. **Discard** returns to the last launched roster. To get the stock roster back, stop the stack and run `python3 ccc_scripts/build_swarm_config.py`, which overwrites the saved edits.

When there is spare memory, Configure raises each agent's Context to use it, up to **Max KV cache**, or 16384 tokens in total for that model's server when it is blank. A Context you change under **✎ Edit** is left as you set it and is not raised again.

**Role / Prompt** is the agent's system prompt. The most impactful prompt to tune is `foreman`, which directly controls router mode quality.

API: `PUT /api/agents/<name>/prompt {system_prompt}`.

---

## 9. Screens and panels

The UI has one layout and two screens. `?layout=coordinator` and `?layout=default` both open it.

### Configure Agents

| Panel | Controls |
|-------|----------|
| Title row | **Workspace Prompt →** |
| Stack engine | `llama.cpp (llama-server)` · `vLLM` · `MLX` |
| Budget | **⚡ Auto-tune to fit budget** · **↺ Restore defaults** |
| Memory by model group | Memory per model server (one-line summary; click to open) |
| KV cache by slot | KV use per slot (one-line summary; click to open) |
| Agents in Workspace | **+ Add Agent** · **✎ Edit** · **🗑** |
| 🕸 Agent Execution Graph | Eight patterns · **🔗 Add Edge** · **+ Add Node** · **↺ Reset to Pattern** · **⤺ Restore Defaults** · **↻ Refresh Models** · on the Router pattern, **Run all candidates** (off: the router picks which candidates run; routing needs an acyclic graph) |
| Saved graphs | **Load graph…** · **💾 Save…** · **Save As…** · **Delete** |

### Workspace Prompt

| Panel | Controls |
|-------|----------|
| Title row | **LIVE / OFFLINE** · **← Configure Agents** |
| Mode | Mode selector, with role pickers for Python modes |
| Actions | **⟲ Prompt History** · **🚀 Launch Agent Swarm** · **⏹ Shutdown Agent Swarm** · **+ New Prompt** |
| 💬 Session tab | **Prompt Session** · **Coordinator Team** replies · composer with Send (➤) · **Save answers** · **Recall past answers** · **Use lessons** · **Lessons…** |
| Messages tab | **Message pathways** (`−` `+` `Fit` `⟲` `⧉`) |
| 📊 Live Statistics tab | Auto-tune table · **Memory by model group** · **KV cache by slot** · **Active Agents** (**💾 Save to file**, **🧹 Clear KV cache**). Memory, KV and the per-engine cache lines (KV, MLX, vLLM) are closed one-line summaries until clicked. |

The header has **?** for help and **☾** for the theme. Dialogs close on Escape.

---

## 10. Saving results

- **Code block toolbar** — each code block in a reply has buttons to edit, copy, open and save it.
- **💾 Save to file** — on Live Statistics, downloads a JSON snapshot of the current cache usage.

---

## 11. Tips and best practices

**5–7 agents is the sweet spot.** Large swarms (12–16) risk VRAM exhaustion and KV token overflow. Use large swarms only for high-level exploration prompts.

**🧹 Clear KV cache and + New Prompt before every new major prompt.** Stale KV cache causes agents to reference earlier unrelated context.

**Temperature 0.10–0.25 for code.** Higher values cause agents to contradict each other across parallel responses. Reserve 0.40–0.70 for brainstorming.

**Tune foreman for router mode.** The foreman system prompt is the main lever on classification quality. Edit it with **✎ Edit → Role / Prompt**.

**Use pipeline for multi-step generation.** architect → programmer → reviewer is the canonical chain. A synthesizer on the last stage gives a clean final answer.

**Use cascade for best-of-N.** Run 4–6 agents in parallel and let the synthesizer pick the strongest parts of each response.

**Save graphs for recurring workflows.** Once a drawn graph works, **💾 Save…** it and pick it from **Load graph…** or the mode selector.

**Mix llama.cpp and MLX on Apple Silicon.** Set one agent's **Inference Backend** to MLX under **✎ Edit** to compare it against llama.cpp on the same prompt. MLX often produces code faster per-token on M-series hardware.

