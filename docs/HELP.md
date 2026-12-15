# Cofiswarm Desktop — Help Reference

Quick answers to common questions. For full detail see `USER_MANUAL.md` and `CAPABILITIES.md`.

---

## Getting started in 60 seconds

```bash
# 1. Build C++ binaries (first time only)
npm run build:bin

# 2. List any llama-server processes already running
./ccc_scripts/brewctl check

# 3. Launch
./ccc_scripts/cofiswarm-2-launch.sh

# 4. Open http://localhost:3000
#    Configure Agents: pick an engine and a pattern → Workspace Prompt →
#    Workspace Prompt: 🚀 Launch Agent Swarm → wait for LIVE → type a prompt → Enter
```

---

## Workspace prompt workflow

Operator path on `?layout=coordinator` (header **?**). Do not prompt until **LIVE** / toast **Swarm online** (health poll every 2s, 90s cap).

```
Pattern → Configure Agents → Workspace Prompt → Launch Agent Swarm
  → wait for toasts → intelligent prompt → Coordinator Team (SSE)
  → Live Statistics (KV, every 1s)
```

```mermaid
flowchart LR
  UI["React UI :3000"] --> P["proxy :3002"]
  P --> C["coordinator :8000"]
  C --> M["active mode"]
  M --> A["llama / MLX / vLLM"]
```

Prompt hop: composer → `useSubmitHandlers` (`kv_pressure` = max usage, `temperature` 0.7) → `POST /api/architect/stream` → C++ stream route → agents. The 0.7 applies to every agent for that run. A request that omits `temperature`, or sends null, leaves each agent's own (**✎ Edit → Temperature**, blank is 0.8). KV **> 0.70** shrinks `max_select` by 1; **> 0.85** by 2.

---

## UI controls

| Control | What it does |
|---|---|
| **Workspace Prompt →** / **← Configure Agents** | Switch between the two screens. |
| **Stack engine** | (Configure Agents.) `llama.cpp (llama-server)`, `vLLM` or `MLX` for the whole roster. |
| **⚡ Auto-tune to fit budget** / **↺ Restore defaults** | (Configure Agents.) Fit the roster to this machine's memory, or undo that. |
| **+ Add Agent** / **✎ Edit** / **🗑** | (Agents in Workspace.) Add, edit or remove an agent. Edit covers model, context, temperature, prompt and inference backend, applied at the next launch. |
| **Agent Execution Graph** | (Configure Agents.) Pick one of eight patterns, then **🔗 Add Edge**, **+ Add Node**, **↺ Reset to Pattern**, **⤺ Restore Defaults**, **↻ Refresh Models**. On the Router pattern, **Run all candidates** off lets the router's classifier pick which candidates run; on runs them all. Routing needs an acyclic graph. |
| **Load graph… / 💾 Save… / Save As… / Delete** | Save a drawn graph under a name and load it again. A saved graph appears in the mode selector. Saving a new graph stops a running prompt. |
| **LIVE / OFFLINE** | Coordinator status on Workspace Prompt. OFFLINE means no swarm is deployed — click **🚀 Launch Agent Swarm** first. |
| **Mode selector** | (Workspace Prompt.) flat / pipeline / cascade / router / map_reduce / speculative / critic_debate / tree_of_thought, plus saved graphs. |
| **🚀 Launch Agent Swarm** / **⏹ Shutdown Agent Swarm** | Start or stop the swarm. Shutdown, or a launch that deploys, stops a running prompt. |
| **+ New Prompt** | Start a new session. A running prompt is stopped. |
| **⟲ Prompt History** | Reopen an earlier session. |
| **💬 Session** | Tab with the Coordinator Team replies and the composer. |
| **Messages** | Tab with the Message pathways. The speaking agent lights while a prompt runs. |
| **Send (➤) / Enter** | Send the prompt under the active mode. The Workspace sends temperature 0.7. |
| **Save answers** / **Recall past answers** / **Use lessons** | Under the composer. Save is on; recall and lessons are off. **Lessons…** lists saved lessons. |
| **📊 Live Statistics** | Tab with Memory by model group, KV cache by slot and Active Agents (**💾 Save to file**, **🧹 Clear KV cache**). Memory, KV and the per-engine cache lines (KV, MLX, vLLM) are one-line summaries; click one to open its table and bar. The MLX CACHE card also counts the embedder's memory when no MLX agent has a reading of its own. |
| **🧹 Clear KV cache** | Free KV slots on all servers and restart MLX servers. It does not start a new session; **+ New Prompt** does. |
| **Code block toolbar** | Edit, copy, open or save a code block in a reply. |
| **👍 / 👎** | Mark a saved reply as a good or bad answer. Click the marked one again to clear it. |
| **☾** | Theme. |
| **?** | In-app help. |

---

## Orchestration modes

| Mode | Behaviour | When to use |
|---|---|---|
| `flat` | Broadcast to every deployed agent in parallel; no reducer. | Cross-reference different roles on the same question. |
| `pipeline` | Sequential chain; each agent gets the previous output. Optional synthesizer consolidates. | Architect → programmer → reviewer workflows. |
| `cascade` | Parallel broadcast + synthesizer reduces all answers into one. | Best answer from N models with a coherent final response. |
| `router` | Classifier (foreman) picks ≤ `max_select` agents from the roster; load-aware. | Save tokens when only a subset of agents is relevant. |
| `map_reduce` | Splits the prompt into chunks, maps across agents, synthesizes findings. | Long inputs. |
| `speculative` | Drafter proposes; verifier confirms or corrects. Pick both agents beside the mode selector. The verifier sees each draft block and repeats or corrects it, under a fixed instruction rather than its own role. | Fast drafts with a check. |
| `critic_debate` | Generator proposes; critic reviews until it replies only SHIP, or max rounds. Pick both roles beside the mode selector. | Iterative refinement. |
| `tree_of_thought` | Branches candidates per depth, scores and prunes, returns the best path. Pick generator and scorer. | Open design questions. |

A graph you save on Configure Agents also appears in the mode selector (for example `graph-orchestrator`). Every pattern except Swarm launches as its own `graph-<pattern>` mode, so even the Router pattern runs as a graph. Pick Swarm, or clear the edges, to run a built-in mode.

### Stopping a loop early

A graph with a loop replays up to **↻ Rounds** times. To make it stop early:

- Tell the critic, in its system prompt, to reply with only SHIP when the work is good, or REWRITE and the reasons when it is not.
- A loop whose critics all answer in prose runs every round. So does "SHIP, but fix X". One SHIP per loop is enough, unless someone replies REWRITE.
- SHIP counts only from an agent that was shown, that round, the work of another agent in the same loop. Work from outside the loop does not count. A critic that runs first in its loop cannot accept anything in round 1, and an empty answer cannot be accepted.
- Each separate loop needs its own SHIP. A REWRITE in any loop keeps all of them going.
- An agent after the critic still runs that round, so the final answer can differ from the text the critic accepted.

---

## Agent roles

| Agent | Speciality |
|---|---|
| `architect` | System design, ASCII UML, component diagrams |
| `foreman` | Planning, role assignment; classifier in router mode |
| `programmer` | Full production-ready code (4096 token output) |
| `security` | OWASP top 10, vulnerability analysis |
| `database` | Schemas, queries, indexing, SQL/NoSQL |
| `frontend` | React, CSS, accessibility, UX patterns |
| `reviewer` | Bugs, code smells, anti-patterns |
| `tester` | Unit tests, integration tests, edge cases |
| `optimizer` | CPU/memory/IO bottlenecks, algorithms |
| `debugger` | Root cause analysis, targeted fixes |
| `reasoner` | Long-form reasoning and root-cause analysis |
| `scout` | Researches options, gathers context, summarises findings |
| `synthesis` | Merges multiple agent outputs into one response |

---

## Inference engines

| Engine | Notes |
|---|---|
| **llama.cpp (llama-server)** | Loads `.gguf` files. `--parallel N` shares one process across same-model agents. |
| **MLX** | `mlx_lm.server` on Apple Silicon (Metal). Loads model directories. Requests serialise per server. |
| **vLLM** | Linux/CUDA, from the `matrix-vllm` conda env. Loads directories of safetensors, not `.gguf`. Cannot share a GPU with llama.cpp. |
| **Mixed** | Set **Inference Backend** per agent under **✎ Edit**. llama.cpp and MLX agents can coexist in one swarm. Every engine, including MLX, is reached through `POST /api/architect/stream`. |

---

## Common issues

| Issue | Fix |
|---|---|
| UI shows OFFLINE | On Workspace Prompt, click **🚀 Launch Agent Swarm**. Check `logs/coordinator.log` if it fails. |
| Agents seem stuck / contradicting | Click **🧹 Clear KV cache** on Live Statistics, then **+ New Prompt**. |
| Session not continuing | **+ New Prompt** starts a new session. Reopen the old one from **⟲ Prompt History**. |
| Only one agent responds in router mode | `foreman` system prompt may need tuning — edit it with **✎ Edit → Role / Prompt**, then launch again. |
| Pipeline output is garbage after stage 2 | A stage failed; check `meta.errors[]` in the API response. The coordinator skips the bad stage automatically. |
| MLX server not starting | Ensure `mlx_lm` is installed (`pip install mlx-lm`) and `MATRIX_MLX_PYTHON` points to the right interpreter. |
| RAG returns no results | Check `bash ccc_scripts/rag-docker-compose.sh status`; index what you need with `RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index DIR --embedder hash`. |
| Out of VRAM / KV overflow | Reduce active agents to 5–7, or use **⚡ Auto-tune to fit budget**. Click **🧹 Clear KV cache** (Live Statistics) between prompts. |
| Cascade taking too long | A slow/runaway proposer is holding the synthesis barrier. Lower `MATRIX_CASCADE_AGENT_DEADLINE_SECS` (default 90s) in `ccc_scripts/matrix-env.sh` and relaunch. An agent with `read_timeout_secs` above 120 (the reasoner: 900) waits that long instead; lower it in its agent file to cap it. |

---

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Enter` | Send the prompt from the composer |
| `⌘/Ctrl+Enter` | Validate (standalone config editor) |
| `⌘/Ctrl+S` | Download config when valid; re-validate otherwise (standalone editor) |
| `⌘/Ctrl+G` | Go to line (standalone editor) |
| `⌘/Ctrl+F` | Find (standalone editor) |
| `⌘/Ctrl+Z` / `⌘/Ctrl+Shift+Z` | Undo / redo (standalone editor) |

---

## Further reading

- **[SETUP.md](xxxxx/SETUP.md)** — installation and first-run walkthrough.
- **[USER_MANUAL.md](xxxxx/USER_MANUAL.md)** — end-to-end usage guide with examples.
- **[USER_MANUAL_ADVANCED.md](xxxxx/USER_MANUAL_ADVANCED.md)** — RAG, per-run metrics, resilience and the config editor.
- **[CAPABILITIES.md](CAPABILITIES.md)** — full API, event taxonomy, env vars, and internals reference.
- **README.md** — project overview, feature list, and repo layout.
