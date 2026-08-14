import { graphSnapshot, nodesToAgents } from './coordinatorData';

test('graphSnapshot captures names, positions, model/role, and KV levers', () => {
  const agents = [
    { id: 'n1', name: 'Lead', model: '/m/a', backend: 'mlx', role: 'plan', x: 40, y: 40 },
    { id: 'n2', name: 'Worker', model: '/m/b', backend: 'llamacpp', role: 'do', x: 300, y: 40, context: 4096, ctx_cap: 2048 },
  ];
  const snap = graphSnapshot(agents);
  expect(snap.nodes).toHaveLength(2);
  expect(snap.nodes[0]).toEqual({ name: 'Lead', model: '/m/a', backend: 'mlx', role: 'plan', x: 40, y: 40 });
  expect(snap.nodes[1]).toMatchObject({ name: 'Worker', context: 4096, ctx_cap: 2048 });
});

test('snapshot -> nodesToAgents round-trips node identity by name and preserves edits', () => {
  const agents = [
    { id: 'n1', name: 'Lead', model: '/m/a', backend: 'mlx', role: 'plan', x: 40, y: 40 },
    { id: 'n2', name: 'Worker', model: '/m/b', backend: 'llamacpp', role: 'do', x: 300, y: 40, context: 4096 },
  ];
  const restored = nodesToAgents(graphSnapshot(agents).nodes);
  expect(restored.map((a) => a.id)).toEqual(['Lead', 'Worker']); // id === name so edges (by name) map back
  expect(restored[0]).toMatchObject({ name: 'Lead', model: '/m/a', x: 40, y: 40 });
  // 'llamacpp' goes IN and 'llama' comes OUT: the proxy only dispatches on
  // 'llama', so the legacy id is normalised on the way through rather than
  // round-tripped into a config the control plane would misclassify.
  expect(restored[1]).toMatchObject({ name: 'Worker', backend: 'llama', context: 4096 });
});

test('nodesToAgents tolerates missing positions with a grid fallback', () => {
  const restored = nodesToAgents([{ name: 'A' }, { name: 'B' }]);
  expect(restored[0]).toMatchObject({ id: 'A', name: 'A', x: 40, y: 40 });
  expect(restored[1].x).toBeGreaterThan(restored[0].x); // laid out on the grid
});
