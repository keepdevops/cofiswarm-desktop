"""Integration test for mode presets (#7)."""


def test_preset_save_apply_delete(matrix):
    # Baseline, NOT emptiness. Presets are mirrored to presets/<name>.json and
    # reloaded at startup, and the repo ships core-router / core-cascade /
    # core-pipeline — so this used to assert `== {}` against a store that can
    # only be empty on a checkout where nobody has ever saved a preset and the
    # shipped ones are absent. It passed by accident and then failed forever.
    #
    # What the test is named for is save → apply → delete, and that is
    # verifiable additively: the presets this test creates appear, behave, and
    # disappear, and everything already there is left exactly as it was.
    s, j = matrix.get('/api/presets')
    assert s == 200
    baseline = set(j)
    assert 'design-review' not in baseline and 'router-fast' not in baseline, (
        f"a previous run left its presets behind: {sorted(baseline)}")

    # Save a preset.
    s, j = matrix.put('/api/presets/design-review', {
        'mode': 'cascade',
        'agents': ['programmer', 'reviewer'],
        'synthesizer': 'architect',
    })
    assert s == 200 and j['persisted'] is True

    # Save another with max_select.
    matrix.put('/api/presets/router-fast', {
        'mode': 'router',
        'agents': ['foreman', 'programmer', 'reviewer'],
        'max_select': 1,
    })

    # List shows both, and nothing pre-existing was clobbered.
    s, j = matrix.get('/api/presets')
    assert {'design-review', 'router-fast'} <= set(j)
    assert baseline <= set(j), (
        f"saving a preset dropped existing ones: missing {sorted(baseline - set(j))}")

    # Apply design-review → cascade with that roster + synth.
    s, j = matrix.post('/api/presets/design-review/apply')
    assert s == 200 and j['mode'] == 'cascade'
    assert j['applied']['agents'] == ['programmer', 'reviewer']
    assert j['applied']['synthesizer'] == 'architect'

    # Active mode should now be cascade.
    s, j = matrix.get('/api/modes/active')
    assert j['mode'] == 'cascade'

    # Cascade roster reflects the preset.
    s, j = matrix.get('/api/modes/cascade/agents')
    assert j['agents'] == ['programmer', 'reviewer']
    assert j['synthesizer'] == 'architect'
    assert j['explicit'] is True

    # Delete preset.
    s, j = matrix.delete('/api/presets/design-review')
    assert s == 200 and j['removed'] is True
    s, j = matrix.get('/api/presets')
    assert 'design-review' not in j
    assert 'router-fast' in j, "deleting one preset removed the other"

    # Clean up the survivor too — presets are mirrored to presets/<name>.json,
    # so a leftover here is a real file in the working tree, not just state in
    # one process.
    s, j = matrix.delete('/api/presets/router-fast')
    assert s == 200 and j['removed'] is True
    s, j = matrix.get('/api/presets')
    assert set(j) == baseline, (
        f"store not returned to its starting state: "
        f"added {sorted(set(j) - baseline)}, lost {sorted(baseline - set(j))}")


def test_preset_drops_unknown_agents(matrix):
    matrix.put('/api/presets/has-ghost', {
        'mode': 'flat',
        'agents': ['architect', 'ghost-agent'],
    })
    s, j = matrix.post('/api/presets/has-ghost/apply')
    assert s == 200
    assert j['applied']['agents'] == ['architect']  # ghost dropped
    assert 'ghost-agent' in j['unknown']

    # Clean up: presets are mirrored to presets/<name>.json on disk, so leaving
    # this behind strands a stray preset the coordinator reloads at startup.
    s, j = matrix.delete('/api/presets/has-ghost')
    assert s == 200 and j['removed'] is True
