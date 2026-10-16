# ---------------------------------------------------------------------------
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
