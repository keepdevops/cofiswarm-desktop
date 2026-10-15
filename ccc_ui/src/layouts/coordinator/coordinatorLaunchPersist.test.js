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
    deployed: true, pattern: 'fanout', agents, edges: twoEdges, rounds: 2,
    graphHasCycle: false, graphPresets, payloadFor, onModeChange, ...over,
  });
  return { p, graphPresets, onModeChange, payloadFor };
}

test('unsaved canvas with edges is saved as graph-<pattern> and activated', async () => {
  const { p, graphPresets, onModeChange } = run();
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).toHaveBeenCalledWith('graph-fanout', { name: 'graph-fanout' }, { load: false, force: true });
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
  expect(graphPresets.saveAs).toHaveBeenCalledWith('team', { name: 'team' }, { force: true });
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

test('a launch that did not deploy does nothing', async () => {
  const { p, graphPresets, onModeChange } = run({ deployed: false });
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).not.toHaveBeenCalled();
  expect(graphPresets.autosave).not.toHaveBeenCalled();
  expect(onModeChange).not.toHaveBeenCalled();
});

test('a deployed launch persists even when the captured online prop was stale', async () => {
  const { p, graphPresets, onModeChange } = run({ online: false, deployed: true });
  await expect(p).resolves.toBeNull();
  expect(graphPresets.saveAs).toHaveBeenCalledWith(
    'graph-fanout', { name: 'graph-fanout' }, { load: false, force: true });
  expect(onModeChange).toHaveBeenCalledWith('graph-fanout');
});

afterEach(() => jest.restoreAllMocks());
