# Graph modes are separate from built-in modes

**Date:** 2026-10-15 · **Status:** design approved in chat, spec awaiting review

## Goal

A built-in coordinator mode (`flat`, `pipeline`, `cascade`, `router`) always runs
as that mode. A drawn graph always runs as its own **graph mode**, and the UI
always says so. Today neither holds: launching an unsaved canvas writes its
edges onto the built-in mode, the coordinator then runs that mode as a DAG, and
nothing on screen shows it.

## The bug this fixes

Found on 2026-10-15 while checking each mode through `/api/architect/stream`
(the UI's path):

- `flat` carried 20 edges (architect → every agent → tester) and ran as a
  3-layer DAG: `tester` started at 39.5 s instead of ~5 s.
- `cascade` carried 12 edges (architect → everyone), so `architect` gated the
  other twelve agents.
- The edges came from the per-pattern canvases `pattern:fanout` (22 edges) and
  `pattern:orchestrator` (12) in `/api/graphs`. `PATTERN_TO_MODE` maps `fanout`
  to `flat` and `orchestrator` to `cascade`.

## Decisions (from brainstorming)

| Question | Decision | Why |
|---|---|---|
| Launching an unsaved canvas that has edges | Auto-save it as graph mode `graph-<pattern>` and activate that | One click; never overrides a built-in mode |
| Where to enforce it | The coordinator enforces it, and the UI follows | Also closes the hole for curl, old `swarm-config.json` files and other clients, which is how `flat` broke |
| How the UI learns a mode is a graph | `/api/modes` reports `kind` and `base_mode` | One source of truth; the UI does not re-derive naming rules |

Rejected:
- **Run the base mode and treat edges as a picture.** The canvas would show a
  graph that does not run.
- **Ask at Launch.** One extra click on every launch.
- **UI-only enforcement.** A stale config file would still turn `flat` into a
  graph silently.
- **Infer graph-ness from `/api/graphs` names in the UI.** It duplicates the
  coordinator's naming rules, which is how the two drift apart.

## Facts this design relies on

Verified in code during brainstorming:

- **On the streaming path, edges win over the mode.**
  `coordinator_routes_architect_stream.cpp` (~line 220) calls
  `graph_mode_active()` before the per-mode branches. Any mode with a non-empty
  edge set runs through `run_stream_graph_mode`, whatever its name.
- **The non-streaming `/api/architect` path ignores edges.** A flat run through
  it broadcast to all 13 agents while `flat` held 20 edges.
- **Graph modes already exist.** `custom_modes::apply`
  (`coordinator_custom_modes.cpp`) registers each user-named `/api/graphs` preset
  as a mode named after the preset. Its description is
  `"Custom graph (<base> base)"`, and its edges and rounds are mirrored into
  `modes_config[<name>]`.
- **Some names are excluded.** `is_reserved_mode_name()` covers the four
  built-ins, and `is_pattern_key()` covers `pattern:<id>` autosaves. Neither is
  ever promoted to a mode.
- **The override lives in the UI.** `handleLaunch` in `CoordinatorLayout.js`
  (~line 268) calls `setModeEdges(baseMode, wire, roundsOpt)` when no named
  graph is loaded. `setModeEdges` (`api/modesApi.js`) has no other caller.
- **The label already exists.** `GraphPresetBar` renders
  "→ launches as **X**" from `effectiveMode = namedGraph || baseMode`. It shows
  `flat` even when flat is about to receive edges.
- **The Workspace shows only names.** It renders `patternName · activeMode`
  (`Workspace.js` ~line 187), with nothing that marks a graph.
- **`GET /api/modes` has no structured type.** It returns
  `[{name, description, active}]`, from `coordinator_routes_modes.cpp`.

## Design

### 1. Coordinator (C++)

**1a. Reject edges on built-in modes.** `PUT /api/modes/<name>/agents`
(`coordinator_routes_modes_put.cpp`). When `is_reserved_mode_name(name)` is
true and the body holds a non-empty `edges` array, or a `rounds` integer, the
coordinator answers **400** and changes nothing:

```json
{"error": "built-in mode 'flat' cannot carry edges",
 "mode": "flat",
 "hint": "save the graph as a named graph mode: POST /api/graphs/<name>"}
```

`edges: null` and `edges: []` are still accepted, so stale edges can be
cleared. Every other field (`agents`, `synthesizer`, `order`, policies) is
unchanged. Graph modes keep accepting edges.

**1b. Ignore stale edges at dispatch.** `graph_mode_active()`
(`coordinator_routes_architect_stream_graph.cpp`) returns false for a reserved
mode name. When it skips a non-empty edge set it logs:

```
⚠️  ignoring 20 saved edges on built-in mode 'flat' — save them as a graph mode
```

The log fires once per request, on stderr, like the existing server-only-agent
warning in `coordinator_routes_filters.cpp`. The edges stay in `modes_config`
and are not deleted, so nothing the operator saved is lost.

**1c. `GET /api/modes` reports the mode type.** Each entry gains:

- `"kind": "builtin"` for the four built-ins.
- `"kind": "graph", "base_mode": "<base>"` for modes registered by
  `custom_modes::apply`.

`custom_modes` keeps the base it registered with, so the route can read it
back. Existing fields are unchanged, so older clients keep working.

### 2. UI: Launch, Save, Save As

**2a. One decision function.** New file
`ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.js`, a pure function:

```js
launchTarget({ namedGraph, pattern, edgeCount })
// → { mode, kind: 'builtin' | 'graph', baseMode, autoGraph: boolean }
```

| Canvas state | Result |
|---|---|
| Named graph loaded | `{ mode: namedGraph, kind: 'graph', autoGraph: false }` |
| No named graph, `edgeCount > 0` | `{ mode: 'graph-<pattern>' (or 'graph-custom'), kind: 'graph', autoGraph: true }` |
| No named graph, `edgeCount === 0` | `{ mode: PATTERN_TO_MODE[pattern] or 'cascade', kind: 'builtin' }` |

`baseMode` is always `PATTERN_TO_MODE[pattern] || loadedBase || 'cascade'`,
which matches today's fallback. `handleLaunch` and the label both call this
function, so the label cannot disagree with what Launch does.

**2b. Launch.** In `handleLaunch`:

- **Remove** the `setModeEdges(baseMode, …)` call. Remove `setModeEdges` from
  `modesApi.js` if nothing else uses it.
- When `autoGraph` is true: `graphPresets.saveAs(target.mode, payloadFor(target.mode))`,
  then `onModeChange(target.mode)`. This is the same sequence a named graph
  already uses. The payload's `base_mode` is the pattern's base mode.
- When the kind is built-in: `onModeChange(baseMode)` only, with no edge write.
- The `pattern:<id>` autosave is kept, so the canvas still restores after a
  reload.
- **Failure handling.** If the auto-save or the mode change fails,
  `setLaunchError` surfaces it on Configure. The engines are already up, so the
  Launch result stays successful, but the user is told the graph mode was not
  activated. No silent failures.

`graph-<pattern>` is the scratch graph mode for that card. It is overwritten
on every launch of an unsaved canvas from that card. User-named graphs are never
touched. Save As is how you keep a copy.

**2c. Save / Save As.** No behaviour change: they already create or update a
named graph mode through `/api/graphs`.

### 3. UI: showing graph mode

- **Configure (`GraphPresetBar`).** The label reads from `launchTarget`:
  `→ launches as graph mode graph-fanout (flat base)` or
  `→ launches as flat`. Graph modes get a distinct style
  (`cf-graph__effmode--graph`, using design tokens and no hard-coded colours).
- **Workspace.** When the active mode's `/api/modes` entry has
  `kind: "graph"`, the sub-header shows `fanout · graph-fanout ◆ graph (flat base)`.
  The `kind` comes from the existing modes fetch, so no new request is added.

### 4. Existing data

Saved edges on built-in modes are left in place and ignored (1b), with a
warning that names the mode. They can be cleared with
`PUT /api/modes/<mode>/agents {"edges": null}`. There is no automatic
migration. The two cases on this machine were already cleared by hand on
2026-10-15.

## Testing

- **C++ (pytest, `ccc_code/cpp/yyyyy/tests/`, next to `test_modes.py`):**
  - Edges on each built-in mode get a 400. `edges: null` gets a 200.
  - Edges on a graph mode get a 200.
  - A built-in mode with edges injected into its config streams as its base
    mode (no `layer` field in `stage` events), and the warning is logged.
  - `/api/modes` returns `kind` and `base_mode`.
- **UI (Jest):**
  - `launchTarget`: every row of the table in 2a.
  - `GraphPresetBar`: both label forms.
  - `handleLaunch`: an unsaved canvas with edges calls `saveAs('graph-fanout', …)`
    and `onModeChange('graph-fanout')`, and never calls `setModeEdges`.
  - Workspace: the badge renders for `kind: "graph"` and is absent for
    `builtin`.
- **End to end:** rebuild `dist/bin`, launch the `fanout` card from the UI,
  confirm `graph-fanout` is active and labelled, then switch to `flat` and rerun
  the four-mode stream harness. `flat` must broadcast (all agents start within
  seconds), and `pipeline`, `cascade` and `router` must be unchanged.

## File size

`CoordinatorLayout.js` is 422 lines, already over the 250–300 line rule. New
logic goes in `coordinatorLaunchTarget.js`. The plan should also move the
post-deploy persist block out of `handleLaunch` into that module or a
`useLaunchPersist` hook, so the layout file shrinks rather than grows. C++ edits
are a few lines each in files under 300 lines; the plan confirms each one's
size.

## Out of scope

- Migrating or deleting edges already saved on built-in modes (see section 4).
- Making the non-streaming `/api/architect` path run graph modes. That path
  was not changed and is not what the UI uses.
- Renaming or listing auto `graph-<pattern>` modes differently from
  user-named graphs in the Load picker.
