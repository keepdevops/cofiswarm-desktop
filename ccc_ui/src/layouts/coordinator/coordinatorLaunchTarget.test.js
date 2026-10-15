import {
  launchTarget, describeLaunchTarget, autoGraphName, isReservedGraphName, isNewNamedGraph,
  BUILTIN_MODES,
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

test('a legacy preset named after a built-in mode is not a named graph', () => {
  expect(launchTarget({ namedGraph: 'flat', pattern: 'swarm', edgeCount: 0 }))
    .toMatchObject({ mode: 'flat', kind: 'builtin' });
  expect(launchTarget({ namedGraph: 'flat', pattern: 'fanout', edgeCount: 2 }))
    .toMatchObject({ mode: 'graph-fanout', kind: 'graph', autoGraph: true });
});

test('python orchestrate mode names are reserved', () => {
  expect(isReservedGraphName('map_reduce')).toBe(true);
});

test('isNewNamedGraph is only a name that is not loaded and not already saved', () => {
  const presets = [{ name: 'graph-fanout' }, { name: 'new' }];
  expect(isNewNamedGraph('prompt-clear-check', { loadedName: null, presets })).toBe(true);
  expect(isNewNamedGraph('graph-fanout', { loadedName: null, presets })).toBe(false);
  expect(isNewNamedGraph('prompt-clear-check', { loadedName: 'prompt-clear-check', presets })).toBe(false);
  expect(isNewNamedGraph(undefined, { loadedName: 'prompt-clear-check', presets })).toBe(false);
});
