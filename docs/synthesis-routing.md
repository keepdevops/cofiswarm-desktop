# Synthesizer routing & the scout / mlx-scout finding

_Verified 2026-07-10 against the live stack (proxy :3002) by tracing a real
cascade run end-to-end and inspecting all 13 saved graphs._

## TL;DR

Three agents carry the `synthesis` tag — **`synthesis`** (Llama-3.1-8B, :8081),
**`scout`** (gemma-2-2b, :8083), and **`mlx-scout`** (Llama-3.2-1B MLX, :8082).
Only **one** ever runs as the cascade reducer, and it resolves to **`synthesis`**.
`scout` and `mlx-scout` are **standby fallbacks that no active pattern routes to**
— ~3.5 GB of idle, resident weights.

## How the synthesizer is chosen

`cpp_core/src/coordinator_routes_mlx.cpp:277` (cascade) picks the **first agent
whose tag starts with `synthesis`, else the last agent in the roster**. With the
shipped roster order this resolves to the agent literally named `synthesis`
(:8081) — confirmed empirically: a live cascade prompt emitted
`synthesis_start → {"agent":"synthesis"}`, and only :8081's `tokens_predicted`
counter advanced. `scout` and `mlx-scout` counters did not move.

## What routes to scout / mlx-scout, by base mode

| Pattern (base mode) | Reaches scout / mlx-scout? | Why |
|---|---|---|
| Orchestrator, Hierarchical, Debate (**cascade**) | **No** | Reducer resolves to `synthesis`; the other two synthesis-tagged agents are unused fallbacks. |
| Sequential Pipeline, Reflective (**pipeline**) | **No** | Uses the named terminal synthesizer in the chain; scout/mlx-scout aren't in it. |
| Router (**router**) | **Rarely** | Classifier picks by task tag; synthesis-tagged agents only under a docs/summary policy. |
| Fan-Out, Parallel Swarm (**flat**) | **Yes** | Flat broadcasts to *every* agent with no reducer — both receive the prompt. |
| Any saved custom graph | **No** | In all 13 graphs they are nodes with **zero inbound/outbound edges**. |

## Two caveats

1. **mlx-scout is an observability blind spot.** The MLX backend does not expose
   KV metrics (`kv_used`/`kv_total`/`tokens_per_decode` return `null`), so
   `/api/pressure`, the Live Statistics panel, and threshold alerting can never
   see it saturate. See the null-safe handling in the pressure monitor.
2. **Memory intent vs. reality.** The `synthesis-off-heavy-model` note intended a
   dedicated lightweight synthesizer (gemma-2-2b = `scout`). The first-tag rule
   instead selects `synthesis` on the 8B. If the goal is to keep synthesis off
   the heavy model, either reorder the roster so `scout` is the first
   synthesis-tagged agent, or drop the tag from `synthesis`.

## The pattern-selection popup

Selecting a Coordinator pattern opens `PatternRoutingModal`, which surfaces this
finding live and flags agents that are **deployed but never invoked**, for two
independent reasons:

1. **Topology-unreachable** — the agent has no edge in the pattern's graph
   (`reachabilityFor`, checked against the live graph when one exists, else the
   pattern's derived topology). This is the generalized scout/mlx-scout case.
2. **Allow-list-excluded** — the base mode's server-side `agents` list restricts
   the run to a named subset (`allowListGap`, fetched from
   `GET /api/modes/<mode>/agents`), so roster agents outside it never run even
   though they're deployed. The synthesizer is always kept.

Both render as amber warnings listing the affected agents; a broadcast pattern
(no edges, no allow-list) instead confirms every agent is invoked.

Because that popup is shown at pattern-selection (step 1), before agents are
added in Configure (step 2), the same reachability check also runs **per-agent
in the Configure roster** (`unreachableInGraph`, driven by the live edges): an
agent you add starts edge-less and is immediately flagged "⚠ no inbound edge —
won't run", with a Wire affordance to draw an edge to it. This is what actually
catches newly-added agents.

## Reclaiming the RAM

`brewctl reap` will **not** touch them — reap only kills *orphaned* llama-servers
whose port no live agent references, and both are registered agents (mlx-scout
isn't even a llama-server). To free ~3.5 GB, remove them from the roster and
re-Launch (`/api/configure` diffs the roster and tears down the now-unreferenced
:8082/:8083 servers). Safe for cascade/pipeline/router; shrinks the broadcast set
for flat/swarm.
