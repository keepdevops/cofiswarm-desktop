"""Integration tests for the named execution-graph preset store (/api/graphs).

Unlike /api/modes/<name>/agents (gated to the 4 registered modes), these are
keyed by an arbitrary name so all wizard patterns round-trip. Nodes/edges are
stored verbatim (NOT filtered against the live roster) so a saved graph can
reference agents that aren't spawned yet.
"""


def _graph(**over):
    g = {
        'base_mode': 'cascade',
        'nodes': [
            {'name': 'architect', 'model': '/m/a', 'backend': 'mlx', 'role': 'plan', 'x': 40, 'y': 40},
            {'name': 'newbie', 'model': '/m/b', 'backend': 'llamacpp', 'role': 'help', 'x': 300, 'y': 40},
        ],
        'edges': [{'from': 'architect', 'to': 'newbie'}],
        'rounds': 3,
    }
    g.update(over)
    return g


def test_graph_preset_round_trips_full_roster(matrix):
    s, j = matrix.put('/api/graphs/my-graph', _graph())
    assert s == 200
    assert j['persisted'] is True
    s, g = matrix.get('/api/graphs/my-graph')
    assert s == 200
    assert g['name'] == 'my-graph'
    assert g['base_mode'] == 'cascade'
    assert [n['name'] for n in g['nodes']] == ['architect', 'newbie']
    assert g['edges'] == [{'from': 'architect', 'to': 'newbie'}]
    assert g['rounds'] == 3


def test_graph_preset_keeps_nodes_not_in_live_roster(matrix):
    # 'newbie' is not a deployed agent, but a saved graph must retain it.
    matrix.put('/api/graphs/with-new-node', _graph())
    s, g = matrix.get('/api/graphs/with-new-node')
    assert s == 200
    names = [n['name'] for n in g['nodes']]
    assert 'newbie' in names


def test_graph_preset_pattern_id_key_ungated(matrix):
    # A pattern id like 'orchestrator' is NOT a registered mode, yet the graph
    # store must accept it (the modes endpoint would 404).
    s, _ = matrix.put('/api/graphs/pattern:orchestrator', _graph(base_mode='cascade'))
    assert s == 200
    s, g = matrix.get('/api/graphs/pattern:orchestrator')
    assert s == 200
    assert g['base_mode'] == 'cascade'


def test_graph_list_and_delete(matrix):
    matrix.put('/api/graphs/list-me', _graph())
    s, lst = matrix.get('/api/graphs')
    assert s == 200
    entry = next((x for x in lst if x['name'] == 'list-me'), None)
    assert entry is not None
    assert entry['node_count'] == 2
    assert entry['edge_count'] == 1
    s, _ = matrix.delete('/api/graphs/list-me')
    assert s == 200
    s, _ = matrix.get('/api/graphs/list-me')
    assert s == 404


def test_graph_preset_sanitizes_self_loops_and_bad_nodes(matrix):
    dirty = {
        'nodes': [
            {'name': 'ok', 'model': '/m/a'},
            {'model': '/m/x'},          # no name → dropped
            'not-an-object',            # not an object → dropped
        ],
        'edges': [
            {'from': 'ok', 'to': 'ok'},     # self-loop → dropped
            {'from': 'ok', 'to': 'other'},  # kept verbatim (no roster filtering)
        ],
    }
    s, j = matrix.put('/api/graphs/dirty', dirty)
    assert s == 200
    assert [n['name'] for n in j['nodes']] == ['ok']
    assert j['edges'] == [{'from': 'ok', 'to': 'other'}]


def test_graph_get_unknown_is_404(matrix):
    s, _ = matrix.get('/api/graphs/does-not-exist')
    assert s == 404


# ---------------------------------------------------------------------------
# Phase 4 — user-named presets become independently-selectable custom modes
# ---------------------------------------------------------------------------

def _modes(matrix):
    s, j = matrix.get('/api/modes')
    assert s == 200
    return {m['name'] for m in j}


def test_named_preset_becomes_selectable_mode(matrix):
    edges = [{'from': 'architect', 'to': 'reviewer'}]
    matrix.put('/api/graphs/team-alpha', _graph(edges=edges))
    # It now appears in the mode registry alongside the 4 built-ins.
    assert 'team-alpha' in _modes(matrix)
    # And can be made active (would 404 for an unregistered name).
    s, _ = matrix.post('/api/modes/active', {'mode': 'team-alpha'})
    assert s == 200
    s, j = matrix.get('/api/modes/active')
    assert s == 200 and j['mode'] == 'team-alpha'
    # Its executor config carries the preset's edges (filtered to live agents).
    s, g = matrix.get('/api/modes/team-alpha/agents')
    assert s == 200
    assert g['edges'] == edges


def test_pattern_autosave_is_not_a_mode(matrix):
    matrix.put('/api/graphs/pattern:orchestrator', _graph())
    assert 'pattern:orchestrator' not in _modes(matrix)


def test_reserved_name_preset_does_not_shadow_builtin(matrix):
    # Saving a preset literally named 'cascade' must not overwrite the built-in
    # cascade's executor edges nor re-register it.
    matrix.set_roster('cascade', ['programmer', 'reviewer'], synthesizer='architect')
    matrix.put('/api/graphs/cascade', _graph(edges=[{'from': 'architect', 'to': 'reviewer'}]))
    # cascade is still the built-in (roster intact, not the preset's edges).
    s, g = matrix.get('/api/modes/cascade/agents')
    assert s == 200
    assert g['agents'] == ['programmer', 'reviewer']
    # Only the 4 built-ins remain registered under that name (no duplicate).
    assert 'cascade' in _modes(matrix)


def test_deleting_preset_unregisters_the_mode(matrix):
    matrix.put('/api/graphs/team-beta', _graph())
    assert 'team-beta' in _modes(matrix)
    matrix.delete('/api/graphs/team-beta')
    assert 'team-beta' not in _modes(matrix)
    # set_active on the removed mode now 404s.
    s, _ = matrix.post('/api/modes/active', {'mode': 'team-beta'})
    assert s == 404


def test_custom_mode_is_dispatchable_via_base_runner(matrix):
    # /api/dispatch (non-streaming) runs the custom mode's BASE runner (cascade
    # here); the drawn topology drives the streaming path. This mirrors how a
    # built-in cascade mode with edges already behaves (graph only in the stream).
    # Here we just confirm a custom mode dispatches without error and its edges
    # are wired into the executor config for the streaming path.
    matrix.put('/api/graphs/chain-graph',
               _graph(edges=[{'from': 'architect', 'to': 'reviewer'}]))
    s, cfg = matrix.get('/api/modes/chain-graph/agents')
    assert s == 200 and cfg['edges'] == [{'from': 'architect', 'to': 'reviewer'}]
    matrix.post('/api/modes/active', {'mode': 'chain-graph'})
    env = matrix.dispatch('build a thing')
    # Base cascade with no synthesizer degrades to a broadcast over live agents.
    assert len(env['agents']) > 0
