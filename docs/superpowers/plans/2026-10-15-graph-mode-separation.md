# Graph Mode Separation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Built-in coordinator modes always run as themselves. A drawn graph always runs as its own graph mode, and the UI says which one will run.

**Architecture:** The coordinator rejects edges written to the four built-in modes, ignores any already stored (with a warning), and labels each `/api/modes` entry with `kind` and `base_mode`. The UI stops writing canvas edges onto built-in modes. Instead, one pure helper (`launchTarget`) decides whether Launch activates a built-in mode, a named graph mode, or an auto `graph-<pattern>` mode, and the Configure label and the Workspace badge use the same answer.

**Tech Stack:** C++17 coordinator (cpp-httplib, nlohmann::json), pytest integration tests against a live coordinator with mock agents, React 18 with Jest and Testing Library via craco.

**Spec:** `docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md`

## Global Constraints

- Built-in mode names are exactly `flat`, `pipeline`, `cascade`, `router` (`custom_modes::is_reserved_mode_name`).
- Auto graph mode name: `graph-<pattern>`, or `graph-custom` when no pattern card is selected.
- 400 body for edges on a built-in mode: `{"error": "built-in mode '<m>' cannot carry edges", "mode": "<m>", "hint": "save the graph as a named graph mode: PUT /api/graphs/<name>"}`.
- Dispatch warning text: `⚠️  ignoring <N> saved edges on built-in mode '<m>' — save them as a graph mode`.
- `edges: null` and `edges: []` on a built-in mode must still return 200 (clearing stays allowed).
- Files stay at 250–300 lines; anything over 300 must shrink or split (`~/.claude/CLAUDE.md`).
- No silent failures: every catch or failure branch logs with `console.error` / `std::cerr`, and user-initiated failures reach the UI.
- Styling uses design tokens only (`var(--cf-gold)`, `var(--space-xs)`, …); no hard-coded colours or spacing.
- Internal names keep the `matrix` prefix; do not rename anything (`CLAUDE.md`, product split).
- Before any git work, read and append to `.cursor/rules/claude-coordination.mdc` (the Cursor agent shares this checkout).
- Commit only the files each task names. `ccc_config/agents/openhands.json` is staged as a deletion from earlier work; do not sweep it into these commits (`git commit -- <paths>`).

## Review Focus

1. **Save As with a reserved name** (`flat`, `pattern:x`). The coordinator never registers it as a mode, so Launch would run plain `flat` and drop the drawn edges without saying so. Expect a refusal toast at save time. Pinned in Task 7.
2. **The auto graph save fails, or the mode switch fails, after the engines are up.** Expect a visible launch error saying which mode did not activate, not a quiet fallback to the previous mode. Pinned in Task 6.
3. **An old `swarm-config.json` with edges on `flat`.** Expect `flat` to broadcast, plus a warning naming the mode and edge count. Pinned in Task 3.
4. **Clearing stale edges with `edges: null` on a built-in mode.** It must keep working, or operators cannot remove leftovers. Pinned in Task 2.
5. **Launching a pattern card whose default topology has no edges** (`swarm`). Expect the built-in mode to be activated and no graph mode created. Pinned in Tasks 5 and 6.

---

## File Map

| File | Change | Responsibility |
|---|---|---|
| `ccc_code/cpp/yyyyy/tests/conftest.py` | modify | `_modes` fixture param; `log_path` on the harness |
| `ccc_code/cpp/yyyyy/tests/test_streaming.py` | modify | graph-execution tests run on graph modes |
| `ccc_code/cpp/yyyyy/tests/test_modes.py` | modify | edge round-trip tests run on a graph mode |
| `ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py` | create | the new rules: 400, ignore with warning, `kind` |
| `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes_put.cpp` | modify | reject edges/rounds on built-ins |
| `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream_graph.cpp` | modify | `graph_mode_active` ignores built-ins |
| `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream_modes.h` | modify | `graph_mode_active` signature |
| `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream.cpp` | modify | pass the mode name |
| `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes.cpp` | modify | `kind` / `base_mode` in `GET /api/modes` |
| `ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.js` | create | `launchTarget`, `describeLaunchTarget`, `BUILTIN_MODES` |
| `ccc_ui/src/layouts/coordinator/coordinatorLaunchPersist.js` | create | post-deploy save and activate (moved out of the layout) |
| `ccc_ui/src/layouts/coordinator/CoordinatorLayout.js` | modify | use the two modules; drop the `setModeEdges` override |
| `ccc_ui/src/hooks/useCoordinatorRefresh.js` | modify | `handleModeChange` returns a boolean and refreshes modes |
| `ccc_ui/src/api/modesApi.js` | modify | delete `setModeEdges` |
| `ccc_ui/src/layouts/coordinator/GraphPresetBar.js` | modify | label from `launchTarget`; reserved-name guard |
| `ccc_ui/src/layouts/coordinator/ConfigureAgents.js` | modify | pass `launchTarget` through |
| `ccc_ui/src/layouts/coordinator/Workspace.js` | modify | `◆ graph` badge |
| `ccc_ui/src/layouts/coordinator/coordinator-screens.css` | modify | `--graph` label and badge styles |
| `CLAUDE.md` | modify | one Gotchas bullet |

**Commands used throughout**

- Build the C++ binaries (from the repo root): `npm run build:bin`. This writes `ccc_code/cpp/yyyyy/coordinator`, which pytest runs, and copies it to `dist/bin/`.
- Run C++ tests (from `ccc_code/cpp/yyyyy`): `python3 -m pytest tests/<file>.py -v`. They bind port 18000; the dev stack on 8000 is unaffected.
- Run UI tests (from the repo root): `CI=true npm test -- --testPathPattern='<pattern>'`.
- Activate the control-plane env first: `conda activate vllm-env`.

---

### Task 1: Move existing graph-execution tests onto graph modes

These tests write edges onto `flat` / `cascade`, which Task 2 forbids. Move them onto graph modes first, against the **current** binary, so they stay green, and so Tasks 2–3 change behaviour without also changing the tests' meaning. This task only changes tests.

**Files:**
- Modify: `ccc_code/cpp/yyyyy/tests/test_streaming.py` (the four `test_stream_graph_*` tests, ~lines 106–186)
- Modify: `ccc_code/cpp/yyyyy/tests/test_modes.py` (the edge tests, ~lines 234–292)

**Interfaces:**
- Produces: `_graph_mode(matrix, name, edges, rounds=None, roster=None, base_mode='flat')` in `test_streaming.py`, and `_make_graph_mode(matrix, name='g1')` in `test_modes.py`. Each test file keeps its own helper, since neither is shared.

- [ ] **Step 1: Add the helper to `test_streaming.py`**

Insert after `_agents_with_tokens` (~line 36):

```python
def _graph_mode(matrix, name, edges, rounds=None, roster=None, base_mode='flat'):
    """Register a named graph mode via the preset store and activate it.

    Built-in modes no longer carry edges; a drawn topology runs as its own
    graph mode (custom_modes::apply), which is what the UI launches."""
    body = {'base_mode': base_mode, 'nodes': [], 'edges': edges}
    if rounds is not None:
        body['rounds'] = rounds
    s, j = matrix.put(f'/api/graphs/{name}', body)
    assert s == 200, f"graph preset {name} failed: {j}"
    if roster:
        matrix.set_roster(name, roster)
    matrix.set_mode(name)
```

- [ ] **Step 2: Rewrite the four graph tests to use it**

Replace `test_stream_graph_runs_dag_with_fanin`, `test_stream_graph_cycle_runs_bounded_iteration`, `test_stream_graph_rounds_default_two` and `test_stream_graph_acyclic_runs_single_pass` with:

```python
def test_stream_graph_runs_dag_with_fanin(matrix):
    # A diamond over the 4 agents: architect -> {foreman, programmer} -> reviewer,
    # run as a graph mode on a flat base so no synthesizer muddies the assertions.
    _graph_mode(matrix, 'diamond', [
        {'from': 'architect', 'to': 'foreman'},
        {'from': 'architect', 'to': 'programmer'},
        {'from': 'foreman', 'to': 'reviewer'},
        {'from': 'programmer', 'to': 'reviewer'},
    ])
    events = _stream(matrix, 'build a diamond')
    assert _by_event(events, 'done')
    # All four nodes execute; graph mode emits pipeline-style stage events.
    stage = _by_event(events, 'stage')
    assert len(stage) == 4
    assert all(e['data']['total'] == 4 for e in stage)
    # architect is the sole source (runs first), reviewer the sole sink (last).
    assert stage[0]['data']['agent'] == 'architect'
    assert stage[-1]['data']['agent'] == 'reviewer'
    # The sink's prompt fans in BOTH predecessors' outputs.
    sink_prompt = matrix.mocks['reviewer'].prompts_received[-1]
    assert 'foreman' in sink_prompt and 'programmer' in sink_prompt
    done_agents = sorted(e['data']['agent'] for e in _by_event(events, 'agent_done'))
    assert done_agents == ['architect', 'foreman', 'programmer', 'reviewer']


def test_stream_graph_cycle_runs_bounded_iteration(matrix):
    # A 2-cycle (architect <-> reviewer) is executed as bounded iteration: the
    # feedback edge is peeled, and the graph replays `rounds` times.
    _graph_mode(matrix, 'debate2', [
        {'from': 'architect', 'to': 'reviewer'},
        {'from': 'reviewer', 'to': 'architect'},
    ], rounds=3, roster=['architect', 'reviewer'])
    events = _stream(matrix, 'debate this')
    stage = _by_event(events, 'stage')
    # 2 nodes × 3 rounds = 6 stage events, spanning rounds 0..2.
    assert len(stage) == 6
    assert all(e['data']['total'] == 6 for e in stage)
    assert sorted({e['data']['round'] for e in stage}) == [0, 1, 2]
    done = [e['data']['agent'] for e in _by_event(events, 'agent_done')]
    assert done.count('architect') == 3 and done.count('reviewer') == 3
    assert _by_event(events, 'done')


def test_stream_graph_rounds_default_two(matrix):
    # Cyclic graph without an explicit rounds → default of 2.
    _graph_mode(matrix, 'cycle-default', [
        {'from': 'architect', 'to': 'reviewer'},
        {'from': 'reviewer', 'to': 'architect'},
    ], roster=['architect', 'reviewer'])
    events = _stream(matrix)
    assert len(_by_event(events, 'stage')) == 4  # 2 nodes × 2 rounds


def test_stream_graph_acyclic_runs_single_pass(matrix):
    # An acyclic graph ignores rounds entirely — exactly one pass.
    _graph_mode(matrix, 'acyclic', [{'from': 'architect', 'to': 'reviewer'}],
                rounds=5, roster=['architect', 'reviewer'])
    events = _stream(matrix)
    stage = _by_event(events, 'stage')
    assert len(stage) == 2  # 2 nodes × 1 round despite rounds=5
    assert all(e['data']['round'] == 0 for e in stage)
```

- [ ] **Step 3: Rewrite the edge tests in `test_modes.py` onto a graph mode**

Replace the block from `# Per-mode execution-graph edges (topology round-trip — Phase A)` through the end of `test_edges_persist_independently_of_roster` with:

```python
# Per-mode execution-graph edges (topology round-trip — Phase A). Edges live on
# graph modes only; built-in modes reject them (test_builtin_mode_edges.py).
# ---------------------------------------------------------------------------

def _make_graph_mode(matrix, name='g1'):
    s, j = matrix.put(f'/api/graphs/{name}', {'base_mode': 'cascade', 'nodes': [], 'edges': []})
    assert s == 200, j
    return name


def test_edges_round_trip(matrix):
    g1 = _make_graph_mode(matrix)
    edges = [{'from': 'architect', 'to': 'programmer'},
             {'from': 'architect', 'to': 'reviewer'}]
    s, j = matrix.put(f'/api/modes/{g1}/agents', {'edges': edges})
    assert s == 200
    assert j['edges'] == edges
    s, g = matrix.get(f'/api/modes/{g1}/agents')
    assert s == 200
    assert g['edges'] == edges


def test_edges_drop_unknown_self_loops_and_dupes(matrix):
    g1 = _make_graph_mode(matrix)
    s, j = matrix.put(f'/api/modes/{g1}/agents', {'edges': [
        {'from': 'architect', 'to': 'ghost'},      # unknown target → dropped
        {'from': 'architect', 'to': 'architect'},  # self-loop → dropped silently
        {'from': 'architect', 'to': 'reviewer'},   # valid
        {'from': 'architect', 'to': 'reviewer'},   # duplicate → collapsed
    ]})
    assert s == 200
    assert j['edges'] == [{'from': 'architect', 'to': 'reviewer'}]
    assert {'from': 'architect', 'to': 'ghost'} in j['unknown_edges']


def test_edges_null_clears_the_override(matrix):
    g1 = _make_graph_mode(matrix)
    matrix.put(f'/api/modes/{g1}/agents',
               {'edges': [{'from': 'architect', 'to': 'reviewer'}]})
    s, j = matrix.put(f'/api/modes/{g1}/agents', {'edges': None})
    assert s == 200
    assert j['edges'] is None
    s, g = matrix.get(f'/api/modes/{g1}/agents')
    assert s == 200
    assert not g.get('edges')  # key absent or empty


def test_rounds_round_trip_and_clamped(matrix):
    g1 = _make_graph_mode(matrix)
    s, j = matrix.put(f'/api/modes/{g1}/agents', {'rounds': 4})
    assert s == 200 and j['rounds'] == 4
    s, g = matrix.get(f'/api/modes/{g1}/agents')
    assert s == 200 and g.get('rounds') == 4
    s, j = matrix.put(f'/api/modes/{g1}/agents', {'rounds': 0})
    assert s == 200 and j['rounds'] == 1


def test_edges_persist_independently_of_roster(matrix):
    # Setting edges must not clear a previously-set agent roster (edges-only PUT).
    g1 = _make_graph_mode(matrix)
    matrix.set_roster(g1, ['programmer', 'reviewer'], synthesizer='architect')
    matrix.put(f'/api/modes/{g1}/agents',
               {'edges': [{'from': 'programmer', 'to': 'reviewer'}]})
    s, g = matrix.get(f'/api/modes/{g1}/agents')
    assert s == 200
    assert g['agents'] == ['programmer', 'reviewer']
    assert g.get('synthesizer') == 'architect'
    assert g['edges'] == [{'from': 'programmer', 'to': 'reviewer'}]
```

Keep the `# ----` separator line that sat above the old header comment.

- [ ] **Step 4: Run against the current binary and confirm they pass**

Run (from `ccc_code/cpp/yyyyy`): `python3 -m pytest tests/test_streaming.py tests/test_modes.py -v`
Expected: all PASS. Graph modes already execute edges today, so behaviour is unchanged.

- [ ] **Step 5: Check sizes and commit**

Run: `wc -l tests/test_streaming.py tests/test_modes.py`. Expected: both ≤ 300. `test_modes.py` grows by about 6 lines from 292; if it passes 300, move `_make_graph_mode` and the five edge tests into `tests/test_graph_mode_edges.py` instead.

```bash
git add ccc_code/cpp/yyyyy/tests/test_streaming.py ccc_code/cpp/yyyyy/tests/test_modes.py
git commit -m "Run graph-execution tests on graph modes, not built-in modes.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_code/cpp/yyyyy/tests/test_streaming.py ccc_code/cpp/yyyyy/tests/test_modes.py
```

---

### Task 2: Coordinator rejects edges and rounds on built-in modes

**Files:**
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes_put.cpp` (after the `has_order` 400 block, ~line 37)
- Modify: `ccc_code/cpp/yyyyy/tests/conftest.py` (`_modes` param, `log_path`)
- Create: `ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py`
- Modify: `docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md` (hint wording: `PUT`, not `POST`)

**Interfaces:**
- Consumes: `custom_modes::is_reserved_mode_name(const std::string&)` from `coordinator_custom_modes.h`.
- Produces: `matrix.log_path` (a `pathlib.Path`) and the `'_modes'` key for `@pytest.mark.parametrize('matrix', [...], indirect=True)`. Task 3 uses both.

- [ ] **Step 1: Extend the fixture**

In `conftest.py`, change `MatrixHarness.__init__`:

```python
class MatrixHarness:
    """Convenience wrapper handed to tests."""
    def __init__(self, mocks: dict[str, MockAgent], proc: subprocess.Popen, log_path=None):
        self.mocks = mocks
        self.proc = proc
        self.log_path = log_path

    def log_text(self) -> str:
        return self.log_path.read_text(errors='replace') if self.log_path else ''
```

In the `matrix` fixture, after `agent_specs = DEFAULT_AGENTS + list(extra_env.pop('_extra_agents', []))`, add:

```python
    # '_modes' seeds coordinator.modes in the generated config, e.g. stale edges
    # on a built-in mode as an old swarm-config.json would carry them.
    seed_modes = extra_env.pop('_modes', None)
```

Replace `config = _swarm_config(agent_specs)` with:

```python
    config = _swarm_config(agent_specs)
    if seed_modes:
        config['coordinator']['modes'] = seed_modes
```

Replace `harness = MatrixHarness(mocks, proc)` with `harness = MatrixHarness(mocks, proc, log_path)`. Also update the comment block above `extra_env` so it lists `'_modes'` next to `'_extra_agents'`.

- [ ] **Step 2: Write the failing tests**

Create `tests/test_builtin_mode_edges.py`:

```python
"""Built-in modes (flat/pipeline/cascade/router) never run as graphs.

A drawn topology is its own graph mode (custom_modes, /api/graphs). Writing
edges onto a built-in mode is refused, and edges an older swarm-config.json
left on one are ignored at dispatch with a warning — see
docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md."""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(__file__))
from sse_client import collect_events  # noqa: E402

COORD_PORT = 18000  # matches conftest
BUILTINS = ['flat', 'pipeline', 'cascade', 'router']
EDGE = [{'from': 'architect', 'to': 'reviewer'}]


def _stream(matrix, prompt='hi'):
    return collect_events('127.0.0.1', COORD_PORT,
                          '/api/architect/stream', {'prompt': prompt})


@pytest.mark.parametrize('mode', BUILTINS)
def test_edges_on_builtin_mode_rejected(matrix, mode):
    s, j = matrix.put(f'/api/modes/{mode}/agents', {'edges': EDGE})
    assert s == 400
    assert j['error'] == f"built-in mode '{mode}' cannot carry edges"
    assert j['mode'] == mode
    assert 'PUT /api/graphs/' in j['hint']
    # Nothing was written.
    s, g = matrix.get(f'/api/modes/{mode}/agents')
    assert s == 200 and not g.get('edges')


@pytest.mark.parametrize('mode', BUILTINS)
def test_rounds_on_builtin_mode_rejected(matrix, mode):
    s, j = matrix.put(f'/api/modes/{mode}/agents', {'rounds': 3})
    assert s == 400
    assert j['mode'] == mode


@pytest.mark.parametrize('clear', [None, []])
def test_clearing_edges_on_builtin_mode_still_allowed(matrix, clear):
    s, j = matrix.put('/api/modes/flat/agents', {'edges': clear})
    assert s == 200, j


def test_rejection_does_not_touch_other_fields(matrix):
    # A body mixing a legal roster with illegal edges is refused whole: the
    # roster must not be half-applied.
    s, _ = matrix.put('/api/modes/cascade/agents',
                      {'agents': ['programmer', 'reviewer'], 'edges': EDGE})
    assert s == 400
    s, g = matrix.get('/api/modes/cascade/agents')
    assert g['explicit'] is False


def test_edges_on_graph_mode_still_accepted(matrix):
    s, _ = matrix.put('/api/graphs/team', {'base_mode': 'flat', 'nodes': [], 'edges': []})
    assert s == 200
    s, j = matrix.put('/api/modes/team/agents', {'edges': EDGE})
    assert s == 200 and j['edges'] == EDGE
```

- [ ] **Step 3: Run and confirm they fail**

Run: `python3 -m pytest tests/test_builtin_mode_edges.py -v`
Expected: the two `*_rejected` sets and `test_rejection_does_not_touch_other_fields` FAIL (status 200, not 400). The clearing and graph-mode tests PASS.

- [ ] **Step 4: Implement the guard**

In `coordinator_routes_modes_put.cpp`, add `#include "coordinator_custom_modes.h"` after the existing includes. Then insert directly after the `has_order && mode_name != "pipeline"` 400 block, before the "provide agents, …" check:

```cpp
        // Built-in modes always run as themselves: a drawn topology is its own
        // graph mode (custom_modes, /api/graphs). Edges stamped onto flat or
        // cascade silently turned them into DAGs. Clearing (edges:null / [])
        // stays allowed so stale edges from an older config can be removed.
        const bool sets_edges = body.contains("edges") && body["edges"].is_array()
                                && !body["edges"].empty();
        if (custom_modes::is_reserved_mode_name(mode_name) && (sets_edges || has_rounds)) {
            std::cerr << "⚠️  [modes/" << mode_name << "/agents] REJECTED edges/rounds "
                      << "on built-in mode — use a graph mode" << std::endl;
            res.status = 400;
            res.set_content(json({
                {"error", "built-in mode '" + mode_name + "' cannot carry edges"},
                {"mode", mode_name},
                {"hint", "save the graph as a named graph mode: PUT /api/graphs/<name>"}
            }).dump(), "application/json");
            return;
        }
```

- [ ] **Step 5: Build, then run the new and migrated tests**

Run (repo root): `npm run build:bin`
Run (`ccc_code/cpp/yyyyy`): `python3 -m pytest tests/test_builtin_mode_edges.py tests/test_modes.py tests/test_streaming.py tests/test_graphs.py -v`
Expected: all PASS.

- [ ] **Step 6: Fix the spec's hint wording**

In the spec, under **1a**, change the hint line to `"hint": "save the graph as a named graph mode: PUT /api/graphs/<name>"}`. In the Decisions/Design text, change `POST /api/graphs` to `PUT /api/graphs`. The route in `coordinator_routes_graphs.cpp` is `svr.Put`.

- [ ] **Step 7: Commit**

```bash
git add ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes_put.cpp ccc_code/cpp/yyyyy/tests/conftest.py ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md
git commit -m "Coordinator: refuse edges and rounds on built-in modes.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes_put.cpp ccc_code/cpp/yyyyy/tests/conftest.py ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md
```

---

### Task 3: Ignore stale edges on built-in modes at dispatch

**Files:**
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream_graph.cpp` (`graph_mode_active`, ~line 127)
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream_modes.h` (declaration, ~line 52)
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream.cpp` (call site, ~line 220)
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/config/coordinator_config_validate_entries.h` (`validate_mode_entry`, the `edges` block ~line 85)
- Modify: `ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py`

**Interfaces:**
- Consumes: `matrix.log_text()` and the `'_modes'` fixture param from Task 2.
- Produces: `bool graph_mode_active(const nlohmann::json& cfg, const std::vector<Agent>& agents, const std::string& synth_name, const std::string& mode_name)`.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_builtin_mode_edges.py`:

```python
STALE_FLAT = {'flat': {'edges': [
    {'from': 'architect', 'to': 'reviewer'},
    {'from': 'reviewer', 'to': 'programmer'},
]}}


@pytest.mark.parametrize('matrix', [{'_modes': STALE_FLAT}], indirect=True)
def test_stale_edges_on_builtin_mode_ignored_at_dispatch(matrix):
    matrix.set_mode('flat')
    events = _stream(matrix, 'hi')
    assert any(e['event'] == 'done' for e in events)
    # Graph mode emits one `stage` event per node; flat emits none.
    assert [e for e in events if e['event'] == 'stage'] == []
    # Every agent answered: a broadcast, not a chain.
    answered = {e['data']['agent'] for e in events
                if e['event'] == 'agent_done' and isinstance(e['data'], dict)}
    assert answered == {'architect', 'programmer', 'reviewer', 'foreman'}
    assert "ignoring 2 saved edges on built-in mode 'flat'" in matrix.log_text()


@pytest.mark.parametrize('matrix', [{'_modes': STALE_FLAT}], indirect=True)
def test_stale_edges_on_builtin_mode_warned_at_startup(matrix):
    # The config validator flags it once at startup, before any prompt runs,
    # and must not refuse to start (the coordinator answered set_mode at all).
    matrix.set_mode('flat')
    assert ('[config] coordinator.modes["flat"].edges: built-in modes never run '
            'as graphs; 2 edge(s) will be ignored') in matrix.log_text()


def test_graph_mode_still_runs_as_graph(matrix):
    # Control: the same edges on a graph mode still execute as a DAG.
    matrix.put('/api/graphs/chain', {'base_mode': 'flat', 'nodes': [],
                                     'edges': STALE_FLAT['flat']['edges']})
    matrix.set_mode('chain')
    events = _stream(matrix, 'hi')
    assert len([e for e in events if e['event'] == 'stage']) == 4
```

- [ ] **Step 2: Run and confirm the two new built-in tests fail**

Run: `python3 -m pytest tests/test_builtin_mode_edges.py -k "dispatch or still_runs or startup" -v`
Expected: `test_stale_edges_on_builtin_mode_ignored_at_dispatch` FAILS (stage events present) and `test_stale_edges_on_builtin_mode_warned_at_startup` FAILS (no `[config]` line). `test_graph_mode_still_runs_as_graph` PASSES.

- [ ] **Step 3: Change the signature and implementation**

In `coordinator_routes_architect_stream_modes.h`, replace the declaration and its comment:

```cpp
// True when cfg carries at least one edge whose endpoints are both non-synth
// roster agents AND the mode is a graph mode. Acyclicity is NOT required: an
// acyclic graph runs in a single pass, a cyclic one runs as bounded iteration
// (Phase C). Built-in modes (flat/pipeline/cascade/router) always return false,
// so a stale edge set in an old config cannot turn them into DAGs; that case is
// logged. Graph modes are registered from /api/graphs by custom_modes.
bool graph_mode_active(const nlohmann::json& cfg,
                       const std::vector<Agent>& agents,
                       const std::string& synth_name,
                       const std::string& mode_name);
```

In `coordinator_routes_architect_stream_graph.cpp`, add `#include "coordinator_custom_modes.h"` and `#include <iostream>` to the includes, then replace `graph_mode_active`:

```cpp
bool graph_mode_active(const nlohmann::json& cfg,
                       const std::vector<Agent>& agents,
                       const std::string& synth_name,
                       const std::string& mode_name) {
    // Any non-empty edge set is executable on a graph mode: acyclic graphs run
    // in one pass, cyclic ones run as bounded iteration (Phase C).
    GraphModel g = build_graph(cfg, agents, synth_name);
    if (g.edge_count == 0) return false;
    if (custom_modes::is_reserved_mode_name(mode_name)) {
        std::cerr << "⚠️  ignoring " << g.edge_count << " saved edges on built-in mode '"
                  << mode_name << "' — save them as a graph mode" << std::endl;
        return false;
    }
    return true;
}
```

In `coordinator_routes_architect_stream.cpp`, change the call to:

```cpp
                if (graph_mode_active(*cfg_snap, *agents_snap, synth_name, *mode_snap)) {
```

Also update the comment above it: "when the active mode is a graph mode with a non-empty `edges` graph, run the graph executor; built-in modes ignore stored edges (logged)".

- [ ] **Step 3b: Warn at startup in the config validator**

In `config/coordinator_config_validate_entries.h`, add above `validate_mode_entry`:

```cpp
// The four built-in modes never run as graphs (see custom_modes::is_reserved_mode_name,
// which this mirrors — that header pulls in CoordinatorState, which the validator
// must not depend on). Keep the two lists identical.
inline bool is_builtin_mode_name(const std::string& name) {
    return name == "flat" || name == "pipeline" || name == "cascade" || name == "router";
}
```

In `validate_mode_entry`, inside `if (cfg.contains("edges"))`, after the `else { for … }` loop that checks entry shape (still inside the `else` branch, so `edges` is known to be an array), add:

```cpp
            if (is_builtin_mode_name(mode_name) && !cfg["edges"].empty()) {
                // A warning, not a failure: the edges are ignored at dispatch,
                // and refusing to start over a stale config would be worse.
                warn("coordinator.modes[\"" + mode_name + "\"].edges: built-in modes "
                     "never run as graphs; " + std::to_string(cfg["edges"].size())
                     + " edge(s) will be ignored");
            }
```

Do not set `r.ok = false`. Add `#include <string>` if it is not already reachable.

- [ ] **Step 4: Confirm there are no other callers**

Run (repo root): `grep -rn "graph_mode_active" ccc_code/cpp/yyyyy/cpp_core ccc_code/cpp/yyyyy/tests`
Expected: only the header declaration, the definition, and the one call site. Update any other hit to pass a mode name.

- [ ] **Step 5: Build and run the C++ suites**

Run: `npm run build:bin`, then from `ccc_code/cpp/yyyyy`: `python3 -m pytest tests/test_builtin_mode_edges.py tests/test_streaming.py tests/test_graphs.py tests/test_modes.py -v`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git commit -m "Coordinator: built-in modes ignore stale edges at dispatch, with warnings at startup and dispatch.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_code/cpp/yyyyy/cpp_core/src/config/coordinator_config_validate_entries.h ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream_graph.cpp ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream_modes.h ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_architect_stream.cpp ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py
```

---

### Task 4: `GET /api/modes` reports `kind` and `base_mode`

**Files:**
- Modify: `ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes.cpp` (the `/api/modes` GET handler)
- Modify: `ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py`

**Interfaces:**
- Produces: each `/api/modes` entry is `{name, description, active, kind: "builtin"|"graph", base_mode?: string}`. Task 8 reads `kind` and `base_mode`.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_builtin_mode_edges.py`:

```python
def test_modes_list_reports_kind_and_base(matrix):
    matrix.put('/api/graphs/team', {'base_mode': 'cascade', 'nodes': [], 'edges': EDGE})
    s, modes = matrix.get('/api/modes')
    assert s == 200
    by_name = {m['name']: m for m in modes}
    for b in BUILTINS:
        assert by_name[b]['kind'] == 'builtin'
        assert 'base_mode' not in by_name[b]
    assert by_name['team']['kind'] == 'graph'
    assert by_name['team']['base_mode'] == 'cascade'


def test_modes_list_base_follows_resaved_preset(matrix):
    # custom_modes registers once; the reported base must follow the stored preset.
    matrix.put('/api/graphs/team', {'base_mode': 'cascade', 'nodes': [], 'edges': EDGE})
    matrix.put('/api/graphs/team', {'base_mode': 'flat', 'nodes': [], 'edges': EDGE})
    s, modes = matrix.get('/api/modes')
    assert {m['name']: m for m in modes}['team']['base_mode'] == 'flat'
```

- [ ] **Step 2: Run and confirm they fail**

Run: `python3 -m pytest tests/test_builtin_mode_edges.py -k modes_list -v`
Expected: FAIL with `KeyError: 'kind'`.

- [ ] **Step 3: Implement**

In `coordinator_routes_modes.cpp`, add `#include "coordinator_custom_modes.h"`, and replace the `/api/modes` GET handler body:

```cpp
    svr.Get("/api/modes", [&st](const httplib::Request&, httplib::Response& res) {
        const std::string cur = modes::active();
        // Graph modes are user-named /api/graphs presets (custom_modes). Read the
        // stored preset for base_mode so a re-saved preset reports its new base.
        json presets = json::object();
        {
            std::lock_guard<std::mutex> lock(st.modes_config_mutex);
            if (st.modes_config.contains("_graph_presets")
                && st.modes_config["_graph_presets"].is_object())
                presets = st.modes_config["_graph_presets"];
        }
        json out = json::array();
        for (const auto& m : modes::list()) {
            json item = {{"name", m.name}, {"description", m.description},
                         {"active", m.name == cur}};
            if (!custom_modes::is_reserved_mode_name(m.name) && presets.contains(m.name)) {
                item["kind"] = "graph";
                item["base_mode"] = presets[m.name].value("base_mode", std::string("cascade"));
            } else {
                item["kind"] = "builtin";
            }
            out.push_back(item);
        }
        res.set_content(out.dump(), "application/json");
    });
```

- [ ] **Step 4: Build and run**

Run: `npm run build:bin`, then `python3 -m pytest tests/test_builtin_mode_edges.py tests/test_graphs.py tests/test_modes.py -v`
Expected: all PASS.

- [ ] **Step 5: Run the full C++ suite once**

Run (from `ccc_code/cpp/yyyyy`): `bash tests/run.sh`
Expected: no failures in tests that touch modes, graphs or streaming. Do not stash or check out other revisions to compare: the checkout is shared with the Cursor agent and carries a staged deletion. Record any failure outside modes/graphs/streaming in the task report, with the test name and first error line, rather than fixing it here.

- [ ] **Step 6: Commit**

```bash
git commit -m "Coordinator: /api/modes reports kind (builtin|graph) and base_mode.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_code/cpp/yyyyy/cpp_core/src/coordinator_routes_modes.cpp ccc_code/cpp/yyyyy/tests/test_builtin_mode_edges.py
```

---

### Task 5: `launchTarget`, the single launch decision

**Files:**
- Create: `ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.js`
- Create: `ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.test.js`

**Interfaces:**
- Consumes: `PATTERN_TO_MODE` from `./coordinatorData`.
- Produces:
  - `BUILTIN_MODES: Set<string>`
  - `autoGraphName(pattern: string|null): string`
  - `launchTarget({ namedGraph?, pattern?, edgeCount?, loadedBase? }): { mode: string, kind: 'builtin'|'graph', baseMode: string, autoGraph: boolean }`
  - `describeLaunchTarget(target): string`
  - `isReservedGraphName(name: string): boolean`

- [ ] **Step 1: Write the failing tests**

```js
import {
  launchTarget, describeLaunchTarget, autoGraphName, isReservedGraphName, BUILTIN_MODES,
} from './coordinatorLaunchTarget';

describe('launchTarget', () => {
  test('a loaded named graph launches as itself', () => {
    expect(launchTarget({ namedGraph: 'team', pattern: null, edgeCount: 3, loadedBase: 'flat' }))
      .toEqual({ mode: 'team', kind: 'graph', baseMode: 'flat', autoGraph: false });
  });

  test('an unsaved canvas with edges launches as graph-<pattern>', () => {
    expect(launchTarget({ pattern: 'fanout', edgeCount: 20 }))
      .toEqual({ mode: 'graph-fanout', kind: 'graph', baseMode: 'flat', autoGraph: true });
  });

  test('edges with no pattern card launch as graph-custom', () => {
    expect(launchTarget({ pattern: null, edgeCount: 1 }).mode).toBe('graph-custom');
  });

  test('an edge-less canvas launches its built-in mode', () => {
    expect(launchTarget({ pattern: 'swarm', edgeCount: 0 }))
      .toEqual({ mode: 'flat', kind: 'builtin', baseMode: 'flat', autoGraph: false });
  });

  test('no pattern and no edges falls back to cascade', () => {
    expect(launchTarget({}).mode).toBe('cascade');
  });

  test('a built-in result is never a graph', () => {
    for (const p of ['orchestrator', 'pipeline', 'router', 'swarm']) {
      const t = launchTarget({ pattern: p, edgeCount: 0 });
      expect(BUILTIN_MODES.has(t.mode)).toBe(true);
      expect(t.kind).toBe('builtin');
    }
  });
});

describe('describeLaunchTarget', () => {
  test('graph modes name their base', () => {
    expect(describeLaunchTarget({ mode: 'graph-fanout', kind: 'graph', baseMode: 'flat' }))
      .toBe('graph mode graph-fanout (flat base)');
  });
  test('built-in modes are just the name', () => {
    expect(describeLaunchTarget({ mode: 'flat', kind: 'builtin', baseMode: 'flat' })).toBe('flat');
  });
});

test('autoGraphName', () => {
  expect(autoGraphName('debate')).toBe('graph-debate');
  expect(autoGraphName(null)).toBe('graph-custom');
});

test('isReservedGraphName refuses built-ins and pattern keys', () => {
  expect(isReservedGraphName('flat')).toBe(true);
  expect(isReservedGraphName('pattern:fanout')).toBe(true);
  expect(isReservedGraphName('team')).toBe(false);
});
```

- [ ] **Step 2: Run and confirm it fails**

Run: `CI=true npm test -- --testPathPattern='coordinatorLaunchTarget'`
Expected: FAIL, "Cannot find module './coordinatorLaunchTarget'".

- [ ] **Step 3: Implement**

```js
import { PATTERN_TO_MODE } from './coordinatorData';

/**
 * What Launch will make the coordinator run, decided in one place so the
 * Configure label and the Launch handler cannot disagree.
 *
 * Built-in modes never carry edges (the coordinator refuses them). A canvas
 * with edges therefore runs as a GRAPH MODE: the loaded named graph, or the
 * scratch `graph-<pattern>` mode an unsaved canvas is saved as on Launch.
 * See docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md.
 */
export const BUILTIN_MODES = new Set(['flat', 'pipeline', 'cascade', 'router']);
const PATTERN_PREFIX = 'pattern:';

export function autoGraphName(pattern) {
  return `graph-${pattern || 'custom'}`;
}

// Names the coordinator never promotes to a mode (custom_modes::apply skips them),
// so a graph saved under one would launch as plain base mode with its edges dropped.
export function isReservedGraphName(name) {
  return BUILTIN_MODES.has(name) || String(name).startsWith(PATTERN_PREFIX);
}

export function launchTarget({
  namedGraph = null, pattern = null, edgeCount = 0, loadedBase = null,
} = {}) {
  const baseMode = PATTERN_TO_MODE[pattern] || loadedBase || 'cascade';
  if (namedGraph) return { mode: namedGraph, kind: 'graph', baseMode, autoGraph: false };
  if (edgeCount > 0) {
    return { mode: autoGraphName(pattern), kind: 'graph', baseMode, autoGraph: true };
  }
  return { mode: baseMode, kind: 'builtin', baseMode, autoGraph: false };
}

export function describeLaunchTarget(target) {
  return target.kind === 'graph'
    ? `graph mode ${target.mode} (${target.baseMode} base)`
    : target.mode;
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `CI=true npm test -- --testPathPattern='coordinatorLaunchTarget'`
Expected: PASS (11 tests).

- [ ] **Step 5: Commit**

```bash
git add ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.js ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.test.js
git commit -m "UI: launchTarget decides built-in vs graph mode in one place.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.js ccc_ui/src/layouts/coordinator/coordinatorLaunchTarget.test.js
```

---

### Task 6: Launch saves a graph mode instead of overriding a built-in mode

**Files:**
- Create: `ccc_ui/src/layouts/coordinator/coordinatorLaunchPersist.js`
- Create: `ccc_ui/src/layouts/coordinator/coordinatorLaunchPersist.test.js`
- Modify: `ccc_ui/src/layouts/coordinator/CoordinatorLayout.js` (import, ~lines 211–216, and the persist block in `handleLaunch`, ~lines 252–282)
- Modify: `ccc_ui/src/hooks/useCoordinatorRefresh.js` (`handleModeChange`, ~line 94)
- Modify: `ccc_ui/src/api/modesApi.js` (delete `setModeEdges`)
- Modify: `ccc_ui/src/layouts/coordinator/CoordinatorLayout.relaunch.test.js` (drop the `setModeEdges` mock line)

**Interfaces:**
- Consumes: `launchTarget`, `describeLaunchTarget` (Task 5). `graphPresets` from `useGraphPresets`: `{ loadedName, loadedBase, payload(pattern, agents, edges, rounds, hasCycle), saveAs(name, payload) → Promise<boolean>, autosave(pattern, payload) → Promise<void> }`.
- Produces:
  - `persistLaunchGraph({ online, pattern, agents, edges, rounds, graphHasCycle, graphPresets, payloadFor, onModeChange }) → Promise<string|null>`. It returns the error message to show, or null.
  - `handleModeChange(name) → Promise<boolean>`.
  - `CoordinatorLayout` computes `target` (a `launchTarget` result) and passes it to `ConfigureAgents` as `launchTarget` (Task 7 consumes it).

- [ ] **Step 1: Write the failing tests**

`coordinatorLaunchPersist.test.js`:

```js
import { persistLaunchGraph } from './coordinatorLaunchPersist';

const agents = [{ id: 'a', name: 'architect' }, { id: 'b', name: 'tester' }];
const twoEdges = [{ id: 't:a->b', from: 'a', to: 'b' }, { id: 't:b->a', from: 'b', to: 'a' }];

function presets(over = {}) {
  return {
    loadedName: null,
    loadedBase: null,
    payload: jest.fn(() => ({ base_mode: 'flat', nodes: [], edges: [] })),
    saveAs: jest.fn().mockResolvedValue(true),
    autosave: jest.fn().mockResolvedValue(undefined),
    ...over,
  };
}

function run(over = {}) {
  const graphPresets = over.graphPresets || presets();
  const onModeChange = over.onModeChange || jest.fn().mockResolvedValue(true);
  const payloadFor = jest.fn((name) => ({ name }));
  const p = persistLaunchGraph({
    online: true, pattern: 'fanout', agents, edges: twoEdges, rounds: 2,
    graphHasCycle: false, graphPresets, payloadFor, onModeChange, ...over,
  });
  return { p, graphPresets, onModeChange, payloadFor };
}

test('unsaved canvas with edges is saved as graph-<pattern> and activated', async () => {
  const { p, graphPresets, onModeChange } = run();
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).toHaveBeenCalledWith('graph-fanout', { name: 'graph-fanout' });
  expect(onModeChange).toHaveBeenCalledWith('graph-fanout');
  expect(graphPresets.autosave).toHaveBeenCalledWith('fanout', expect.any(Object));
});

test('an edge-less canvas activates the built-in mode and saves no graph', async () => {
  const { p, graphPresets, onModeChange } = run({ pattern: 'swarm', edges: [] });
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).not.toHaveBeenCalled();
  expect(onModeChange).toHaveBeenCalledWith('flat');
});

test('a loaded named graph is saved in place and activated, no pattern autosave', async () => {
  const graphPresets = presets({ loadedName: 'team', loadedBase: 'cascade' });
  const { p, onModeChange } = run({ graphPresets, pattern: null });
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).toHaveBeenCalledWith('team', { name: 'team' });
  expect(graphPresets.autosave).not.toHaveBeenCalled();
  expect(onModeChange).toHaveBeenCalledWith('team');
});

test('a failed graph save is reported and the mode is not switched', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const graphPresets = presets({ saveAs: jest.fn().mockResolvedValue(false) });
  const { p, onModeChange } = run({ graphPresets });
  await expect(p).resolves.toMatch(/graph mode graph-fanout \(flat base\).*could not be saved/);
  expect(onModeChange).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalled();
});

test('a failed mode switch is reported', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { p } = run({ onModeChange: jest.fn().mockResolvedValue(false) });
  await expect(p).resolves.toMatch(/switching to graph mode graph-fanout/);
});

test('offline does nothing', async () => {
  const { p, graphPresets, onModeChange } = run({ online: false });
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).not.toHaveBeenCalled();
  expect(graphPresets.autosave).not.toHaveBeenCalled();
  expect(onModeChange).not.toHaveBeenCalled();
});

afterEach(() => jest.restoreAllMocks());
```

- [ ] **Step 2: Run and confirm it fails**

Run: `CI=true npm test -- --testPathPattern='coordinatorLaunchPersist'`
Expected: FAIL, "Cannot find module './coordinatorLaunchPersist'".

- [ ] **Step 3: Implement `coordinatorLaunchPersist.js`**

```js
import { launchTarget, describeLaunchTarget } from './coordinatorLaunchTarget';

/**
 * After a successful deploy, make the coordinator run what the canvas shows.
 *
 * Built-in modes never receive edges (the coordinator refuses them). A canvas
 * with edges is saved as a GRAPH MODE — the loaded named graph, or the scratch
 * `graph-<pattern>` — and activated; an edge-less canvas activates its built-in
 * mode. The per-pattern autosave keeps the canvas restorable after a reload.
 *
 * Returns a message for the launch-error banner, or null. The engines are
 * already up when this runs, so a failure here must not fail the launch — but
 * it must be visible: the coordinator would otherwise stay on its previous
 * mode while the label claims otherwise.
 */
export async function persistLaunchGraph({
  online, pattern, agents, edges, rounds, graphHasCycle, graphPresets, payloadFor, onModeChange,
}) {
  if (!online) return null;
  const target = launchTarget({
    namedGraph: graphPresets.loadedName, pattern,
    edgeCount: edges.length, loadedBase: graphPresets.loadedBase,
  });
  const label = describeLaunchTarget(target);

  if (pattern && !graphPresets.loadedName) {
    await graphPresets.autosave(
      pattern, graphPresets.payload(pattern, agents, edges, rounds, graphHasCycle));
  }

  if (target.kind === 'graph') {
    const saved = await graphPresets.saveAs(target.mode, payloadFor(target.mode));
    if (!saved) {
      console.error(`persistLaunchGraph: saving ${label} failed`);
      return `Swarm launched, but ${label} could not be saved — the coordinator `
        + 'is still on its previous mode. See the console for details.';
    }
  }

  const switched = await onModeChange?.(target.mode);
  if (switched === false) {
    console.error(`persistLaunchGraph: switching to ${label} failed`);
    return `Swarm launched, but switching to ${label} failed — the coordinator `
      + 'is still on its previous mode. See the console for details.';
  }
  return null;
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `CI=true npm test -- --testPathPattern='coordinatorLaunchPersist'`
Expected: PASS (6 tests).

- [ ] **Step 5: Make `handleModeChange` report success**

In `useCoordinatorRefresh.js`, replace `handleModeChange`:

```js
  // Resolves true once the coordinator (or the client-side Python registry) is
  // on `name`, false on failure — Launch reports a false to the user. A mode
  // created moments ago (a graph mode saved on Launch) is not yet in `modes`,
  // so the list is refetched rather than only re-flagged.
  const handleModeChange = useCallback(async (name) => {
    try {
      // Python orchestrate modes aren't known to the coordinator (set_active would
      // 400); track them client-side — dispatch routes them to /api/orchestrate.
      if (!PYTHON_ORCHESTRATE_MODES.has(name)) {
        await setActiveMode(name);
      }
      setActiveModeState(name);
      activeModeRef.current = name;
      setModes(prev => prev.map(m => ({ ...m, active: m.name === name })));
      refreshModeReadiness(name, null);
      refreshModes();
      return true;
    } catch (err) {
      console.error('Failed to change mode:', err);
      return false;
    }
  }, [activeModeRef, setActiveModeState, setModes, refreshModeReadiness, refreshModes]);
```

Confirm `refreshModes` is defined above `handleModeChange` in the same hook (it is, ~line 37). Then run `grep -rn "onModeChange\|handleModeChange" ccc_ui/src --include=*.js | grep -v test` and check that no caller relied on it resolving `undefined`.

- [ ] **Step 6: Wire the layout and remove the override**

In `CoordinatorLayout.js`:

1. Delete `import { setModeEdges } from '../../api/modesApi';`.
2. Add:
   ```js
   import { launchTarget } from './coordinatorLaunchTarget';
   import { persistLaunchGraph } from './coordinatorLaunchPersist';
   ```
3. Replace the three lines
   ```js
     const baseMode = PATTERN_TO_MODE[pattern] || graphPresets.loadedBase || 'cascade';
     const namedGraph = graphPresets.loadedName;
     const effectiveMode = namedGraph || baseMode;
   ```
   with
   ```js
     // What Launch will run — the same answer the Configure label shows.
     const target = launchTarget({
       namedGraph: graphPresets.loadedName, pattern,
       edgeCount: edges.length, loadedBase: graphPresets.loadedBase,
     });
   ```
   Keep the comment above them, rewording it to "Built-in mode for an edge-less canvas; a graph mode otherwise".
4. In `handleLaunch`, replace the whole block from the comment `// Persist the drawn graph so it survives a reload…` through the closing `}` of `if (online) { … }` with:
   ```js
      // Built-in modes never receive edges: a canvas with edges launches as a
      // graph mode (named, or the scratch graph-<pattern>). Failures here are
      // shown but do not fail an otherwise-successful deploy.
      const persistError = await persistLaunchGraph({
        online, pattern, agents, edges, rounds, graphHasCycle,
        graphPresets, payloadFor, onModeChange,
      });
      if (persistError) setLaunchError(persistError);
   ```
5. Fix the `handleLaunch` dependency array: remove `baseMode, namedGraph` and keep `onModeChange, payloadFor, graphPresets`.
6. Replace `effectiveMode={effectiveMode}` (ConfigureAgents prop, ~line 380) with `launchTarget={target}`.
7. If `PATTERN_TO_MODE` is now unused in this file, remove it from the import (`grep -n PATTERN_TO_MODE CoordinatorLayout.js`).

- [ ] **Step 7: Delete `setModeEdges` and its doc comment**

In `ccc_ui/src/api/modesApi.js`, delete `export async function setModeEdges(…) { … }` and the `/** … */` comment directly above it. Then delete `modesApi.setModeEdges.mockResolvedValue({});` from `CoordinatorLayout.relaunch.test.js`.

Run: `grep -rn "setModeEdges" ccc_ui/src`
Expected: no output.

- [ ] **Step 8: Run the affected suites**

Run: `CI=true npm test -- --testPathPattern='coordinatorLaunch|CoordinatorLayout|useGraphPresets|useCoordinator'`
Expected: all PASS.

- [ ] **Step 9: Check file sizes**

Run: `wc -l ccc_ui/src/layouts/coordinator/CoordinatorLayout.js ccc_ui/src/layouts/coordinator/coordinatorLaunchPersist.js ccc_ui/src/hooks/useCoordinatorRefresh.js`
Expected: `CoordinatorLayout.js` below its 422-line start; the persist block (~30 lines) moved out. It will still be over 300. Record the number in the task report. Splitting the layout further is not in this plan's scope; the spec only requires that it not grow.

- [ ] **Step 10: Commit**

```bash
git commit -m "UI: Launch saves drawn edges as a graph mode, never onto a built-in mode.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_ui/src/layouts/coordinator/coordinatorLaunchPersist.js ccc_ui/src/layouts/coordinator/coordinatorLaunchPersist.test.js ccc_ui/src/layouts/coordinator/CoordinatorLayout.js ccc_ui/src/hooks/useCoordinatorRefresh.js ccc_ui/src/api/modesApi.js ccc_ui/src/layouts/coordinator/CoordinatorLayout.relaunch.test.js
```

(Add the two new files with `git add` first.)

---

### Task 7: Configure label shows the real launch target; reserved names refused

**Files:**
- Modify: `ccc_ui/src/layouts/coordinator/GraphPresetBar.js`
- Modify: `ccc_ui/src/layouts/coordinator/ConfigureAgents.js` (~line 30 prop, ~line 266 pass-through)
- Modify: `ccc_ui/src/layouts/coordinator/coordinator-screens.css` (after `.cf-graph__effmode--on`, ~line 137)
- Modify: `ccc_ui/src/layouts/coordinator/GraphPresetBar.test.js`

**Interfaces:**
- Consumes: `launchTarget` result (Task 6 passes `launchTarget={target}`); `describeLaunchTarget`, `isReservedGraphName` (Task 5).
- Produces: `GraphPresetBar` prop `launchTarget` (replaces `effectiveMode`); `ConfigureAgents` prop `launchTarget`.

- [ ] **Step 1: Write the failing tests**

In `GraphPresetBar.test.js`, change the `setup` default props: replace `baseMode="pipeline"` and `effectiveMode="pipeline"` with
`launchTarget={{ mode: 'pipeline', kind: 'builtin', baseMode: 'pipeline', autoGraph: false }}`. Then append:

```js
test('label names a built-in mode plainly', () => {
  setup();
  expect(screen.getByText('pipeline').closest('.cf-graph__effmode')).toBeTruthy();
  expect(document.querySelector('.cf-graph__effmode--graph')).toBeNull();
});

test('label marks a graph mode and its base', () => {
  setup({ launchTarget: { mode: 'graph-fanout', kind: 'graph', baseMode: 'flat', autoGraph: true } });
  expect(screen.getByText('graph mode graph-fanout (flat base)')).toBeTruthy();
  expect(document.querySelector('.cf-graph__effmode--graph')).toBeTruthy();
});

test('Save As refuses a reserved name and says so', async () => {
  jest.spyOn(window, 'prompt').mockReturnValue('flat');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { onSaveGraph } = setup();
  fireEvent.click(screen.getByTitle('Save as a new named graph'));
  await waitFor(() => expect(screen.getByText(/"flat" is reserved/)).toBeTruthy());
  expect(onSaveGraph).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run and confirm they fail**

Run: `CI=true npm test -- --testPathPattern='GraphPresetBar'`
Expected: the three new tests FAIL.

- [ ] **Step 3: Implement in `GraphPresetBar.js`**

Add the import:

```js
import { describeLaunchTarget, isReservedGraphName } from './coordinatorLaunchTarget';
```

Change the props from `effectiveMode = ''` to `launchTarget = null`, and update the header comment's last paragraph to: "The label shows what Launch will run: a built-in mode, or a graph mode and its base (see coordinatorLaunchTarget)."

Replace `promptSave`:

```js
  const promptSave = useCallback((seed) => {
    const name = window.prompt('Save Agent Execution Graph as:', seed || '');
    const trimmed = name && name.trim();
    if (!trimmed) return;
    // The coordinator never promotes these to a mode, so the graph would launch
    // as the plain base mode with its edges dropped. Refuse at save time.
    if (isReservedGraphName(trimmed)) {
      console.error(`GraphPresetBar: refused reserved graph name "${trimmed}"`);
      showToast(`"${trimmed}" is reserved — pick another name for this graph.`, 'error');
      return;
    }
    runSave(() => onSaveGraph(trimmed), trimmed);
  }, [onSaveGraph, runSave, showToast]);
```

Replace the `effectiveMode` label block:

```jsx
      {launchTarget && (
        <span className={'cf-graph__effmode cf-graph__effmode--on'
          + (launchTarget.kind === 'graph' ? ' cf-graph__effmode--graph' : '')}
          title={launchTarget.kind === 'graph'
            ? 'Runs the drawn graph as its own mode'
            : 'Runs the built-in mode; no graph edges are sent'}>
          → launches as <strong>{describeLaunchTarget(launchTarget)}</strong>
        </span>
      )}
```

- [ ] **Step 4: Pass the prop through `ConfigureAgents.js`**

Replace `effectiveMode = '',` with `launchTarget = null,` in the props, and `effectiveMode={effectiveMode}` with `launchTarget={launchTarget}` on `<GraphPresetBar>`.

Run: `grep -rn "effectiveMode" ccc_ui/src`
Expected: no output. Fix any remaining hit, test files included.

- [ ] **Step 5: Add the style**

In `coordinator-screens.css`, after `.cf-graph__effmode--on { … }`:

```css
.cf-graph__effmode--graph { color: var(--cf-gold); }
.cf-graph__effmode--graph strong { font-weight: 700; }
```

- [ ] **Step 6: Run and confirm they pass**

Run: `CI=true npm test -- --testPathPattern='GraphPresetBar|ConfigureAgents'`
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git commit -m "UI: Configure label shows built-in vs graph mode; refuse reserved graph names.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_ui/src/layouts/coordinator/GraphPresetBar.js ccc_ui/src/layouts/coordinator/GraphPresetBar.test.js ccc_ui/src/layouts/coordinator/ConfigureAgents.js ccc_ui/src/layouts/coordinator/coordinator-screens.css
```

---

### Task 8: Workspace shows a `◆ graph` badge

**Files:**
- Modify: `ccc_ui/src/layouts/coordinator/Workspace.js` (props ~line 37, sub-header ~line 187)
- Modify: `ccc_ui/src/layouts/coordinator/CoordinatorLayout.js` (destructure `modes`, pass to `<Workspace>`)
- Modify: `ccc_ui/src/layouts/coordinator/coordinator-screens.css`
- Create: `ccc_ui/src/layouts/coordinator/Workspace.graphbadge.test.js`

**Interfaces:**
- Consumes: `/api/modes` entries `{name, kind, base_mode}` (Task 4), which flow as `modes` through `useAppLayoutProps`. `applyModeManifest` spreads `...m`, so `kind` and `base_mode` survive it.
- Produces: `Workspace` prop `modes: Array<{name, kind?, base_mode?}>` (default `[]`).

- [ ] **Step 1: Write the failing test**

```js
import React from 'react';
import { render, screen } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [{ id: 'a', name: 'Lead', model: 'm', role: 'r' }];
const renderWs = (props) => render(
  <Workspace patternName="Fan-out" agents={agents} onConfigure={() => {}} {...props} />);

test('a graph mode shows the graph badge and its base', () => {
  renderWs({
    activeMode: 'graph-fanout',
    modes: [{ name: 'graph-fanout', kind: 'graph', base_mode: 'flat' }],
  });
  expect(screen.getByText(/◆ graph \(flat base\)/)).toBeTruthy();
});

test('a built-in mode shows no badge', () => {
  renderWs({ activeMode: 'flat', modes: [{ name: 'flat', kind: 'builtin' }] });
  expect(screen.queryByText(/◆ graph/)).toBeNull();
});

test('an unknown mode (not yet listed) shows no badge rather than guessing', () => {
  renderWs({ activeMode: 'graph-new', modes: [] });
  expect(screen.queryByText(/◆ graph/)).toBeNull();
});
```

- [ ] **Step 2: Run and confirm it fails**

Run: `CI=true npm test -- --testPathPattern='Workspace.graphbadge'`
Expected: the first test FAILS.

- [ ] **Step 3: Implement in `Workspace.js`**

Add `modes = [],` to the destructured props next to `activeMode = null,`. Above the `return`, add:

```js
  // /api/modes says whether the active mode is a graph (Task: graph-mode
  // separation); never inferred from the name, which would drift.
  const activeInfo = modes.find((m) => m.name === activeMode);
  const graphBase = activeInfo?.kind === 'graph' ? (activeInfo.base_mode || 'cascade') : null;
```

Replace the sub-header paragraph with:

```jsx
      <p className="cf-workspace__sub">
        {patternName}{activeMode ? ` · ${activeMode}` : ''}
        {graphBase && (
          <span className="cf-workspace__graph"
            title="This mode runs the drawn graph, not a built-in mode">
            ◆ graph ({graphBase} base)
          </span>
        )}
      </p>
```

- [ ] **Step 4: Pass `modes` from the layout**

In `CoordinatorLayout.js`, add `modes = [],` to the props destructure (next to `activeMode`), and `modes={modes}` to `<Workspace … />` next to `activeMode={activeMode}`.

- [ ] **Step 5: Add the style**

In `coordinator-screens.css`:

```css
.cf-workspace__graph { color: var(--cf-gold); margin-left: var(--space-xs); }
```

- [ ] **Step 6: Run and check size**

Run: `CI=true npm test -- --testPathPattern='Workspace'`
Expected: all PASS.
Run: `wc -l ccc_ui/src/layouts/coordinator/Workspace.js`. Expected: ≤ 300 (it starts at 291 and gains ~10). If it goes over, move the badge into `WorkspaceModeBadge.js` (a 15-line component taking `{ modes, activeMode }`) and render that.

- [ ] **Step 7: Commit**

```bash
git add ccc_ui/src/layouts/coordinator/Workspace.graphbadge.test.js
git commit -m "UI: Workspace marks an active graph mode with its base.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- ccc_ui/src/layouts/coordinator/Workspace.js ccc_ui/src/layouts/coordinator/Workspace.graphbadge.test.js ccc_ui/src/layouts/coordinator/CoordinatorLayout.js ccc_ui/src/layouts/coordinator/coordinator-screens.css
```

---

### Task 9: End-to-end verification and docs

**Files:**
- Modify: `CLAUDE.md` (Gotchas list)

- [ ] **Step 1: Full test runs**

Run: `CI=true npm test` (repo root). Expected: no failures beyond those already failing at the commit before Task 1. Name any pre-existing failure in the report, with the test name and its first error line.
Run: `bash ccc_code/cpp/yyyyy/tests/run.sh`. Same expectation.

- [ ] **Step 2: Rebuild and restart the dev stack's coordinator and proxy**

Run: `npm run build:bin`. Restart through the owned path, not a blanket kill:
`./ccc_scripts/brewctl down && ./ccc_scripts/brewctl up --no-index`.
If the proxy dies with "Code Signature Invalid" on arm64, run `codesign --force --sign - dist/bin/proxy` (known issue) and retry.

- [ ] **Step 3: Check the stale-edge warning on real config**

Run: `curl -s localhost:8000/api/modes | python3 -m json.tool | grep -E '"name"|"kind"|"base_mode"'`
Expected: four `builtin` entries; any saved graphs show `graph` with a base.

- [ ] **Step 4: Drive the UI once**

Open `http://localhost:3000/?layout=coordinator`. On Configure, pick the **Fan-out** card. The label must read `→ launches as graph mode graph-fanout (flat base)` in gold. Click **Launch Agent Swarm**. The Workspace sub-header must show `◆ graph (flat base)`, and `curl -s localhost:8000/api/modes/active` must return `graph-fanout`. Then pick the **Swarm** card and launch. The label must read `→ launches as flat`, with no badge.

- [ ] **Step 5: Re-run the four-mode stream check**

Using the harness from 2026-10-15 (`modecheck.py`: POST `/api/modes/active`, then stream `/api/architect/stream` and record per-agent first-token and done times), run `flat`, `cascade`, `pipeline` and `router` in turn.
Expected: `flat`, every agent's first token within ~5 s and no `stage` events; `cascade`, parallel then one `synthesis_start`; `pipeline`, strictly sequential; `router`, a `selected` subset only. Set the active mode back to `flat` afterwards.

- [ ] **Step 6: Document the rule in `CLAUDE.md`**

Add to **Gotchas**, after the backend-ids bullet:

```markdown
- **Built-in modes never run as graphs.** `flat`/`pipeline`/`cascade`/`router` reject
  `edges`/`rounds` on `PUT /api/modes/<m>/agents` (HTTP 400; `edges:null` still clears),
  and edges left on one by an older `swarm-config.json` are ignored at dispatch with an
  `⚠️ ignoring N saved edges` line. A drawn topology runs as its own graph mode — a
  named `/api/graphs` preset, or the scratch `graph-<pattern>` the UI saves on Launch.
  `/api/modes` reports `kind: builtin|graph` and `base_mode`. Before this, the UI
  stamped the Fan-out card's edges onto `flat`, which then ran as a 3-layer DAG.
```

- [ ] **Step 7: Commit and log**

```bash
git commit -m "Document that built-in modes never run as graphs.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- CLAUDE.md
```

Append a line to `.cursor/rules/claude-coordination.mdc` listing the task commits, and say whether they are pushed (they are not, unless the user asks).
