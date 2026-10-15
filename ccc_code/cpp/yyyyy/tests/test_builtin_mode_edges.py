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


def test_builtin_set_is_pinned(matrix):
    s, modes = matrix.get('/api/modes')
    assert s == 200
    assert {m['name'] for m in modes if m['kind'] == 'builtin'} == set(BUILTINS)


def test_modes_list_survives_malformed_preset(matrix):
    # Seeding a malformed _graph_presets entry via config aborts startup in
    # custom_modes::register_all (pre-existing, deliberately untouched), so
    # create the preset through the API with a non-string base_mode instead
    # (PUT drops it, so base falls back to cascade; the hand-edited path is
    # covered by code review).
    put_s, put_j = matrix.put('/api/graphs/weird',
                              {'base_mode': 3, 'nodes': [], 'edges': []})
    assert put_s == 200, put_j
    s, modes = matrix.get('/api/modes')
    assert s == 200, modes
    by_name = {m['name']: m for m in modes}
    assert by_name['weird']['kind'] == 'graph'
    assert by_name['weird']['base_mode'] == 'cascade'
