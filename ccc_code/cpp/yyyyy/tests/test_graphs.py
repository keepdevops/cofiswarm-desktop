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
