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
