import { buildDeployRoster } from './coordinatorRoster';

const catalog = [
  { name: 'gemma-2-2b', path: '/models/gemma-2-2b', backend: 'mlx' },
  { name: 'qwen-coder', path: '/models/qwen-coder', backend: 'llamacpp' },
];
const roles = [
  { name: 'architect', model: '/models/gemma-2-2b', engine: 'mlx', system_prompt: 'plan' },
];
const roleModels = { architect: '/models/gemma-2-2b' };

test('existing roles are selected and reused without duplication', () => {
  const nodes = [{ id: 'architect', name: 'architect', model: '/models/gemma-2-2b', backend: 'mlx' }];
  const r = buildDeployRoster(roles, nodes, roleModels, catalog);
  expect(r.selected.has('architect')).toBe(true);
  expect(r.roles).toHaveLength(1); // no synthesized duplicate
  expect(r.unresolved).toEqual([]);
});

test('new node on a scanned model gets a synthesized role and is selected', () => {
  const nodes = [
    { id: 'architect', name: 'architect', model: '/models/gemma-2-2b', backend: 'mlx' },
    { id: 'n101', name: 'Reviewer', model: '/models/qwen-coder', role: 'review code', backend: 'llamacpp' },
  ];
  const r = buildDeployRoster(roles, nodes, roleModels, catalog);
  expect(r.selected.has('Reviewer')).toBe(true);
  const synth = r.roles.find((x) => x.name === 'Reviewer');
  // Node carries the legacy 'llamacpp'; the deploy roster must emit 'llama',
  // the only spelling proxy_configure_spawn.cpp dispatches on.
  expect(synth).toMatchObject({
    name: 'Reviewer', model: '/models/qwen-coder', backend: 'llama',
    engine: 'llama', system_prompt: 'review code',
  });
  expect(r.mergedModels.Reviewer).toBe('/models/qwen-coder');
  expect(r.unresolved).toEqual([]);
});

test('new node with an unscanned model path is reported unresolved, not synthesized', () => {
  const nodes = [{ id: 'n102', name: 'Ghost', model: 'not-a-real-path', backend: 'mlx' }];
  const r = buildDeployRoster(roles, nodes, roleModels, catalog);
  expect(r.unresolved).toEqual(['Ghost']);
  expect(r.roles.find((x) => x.name === 'Ghost')).toBeUndefined();
});

test('per-node context/ctx_cap edits become agent overrides and synthesized role fields', () => {
  const nodes = [
    { id: 'architect', name: 'architect', model: '/models/gemma-2-2b', context: 4096 },
    { id: 'n103', name: 'Big', model: '/models/qwen-coder', context: 8192, ctx_cap: 2048, backend: 'llamacpp' },
  ];
  const r = buildDeployRoster(roles, nodes, roleModels, catalog);
  expect(r.agentOverrides.architect).toEqual({ context: 4096 });
  expect(r.agentOverrides.Big).toEqual({ context: 8192, ctx_cap: 2048 });
  expect(r.roles.find((x) => x.name === 'Big')).toMatchObject({ context: 8192, ctx_cap: 2048 });
});

test('per-node temperature (including 0) becomes an override and synthesized role field', () => {
  const nodes = [
    // 0 is a valid deterministic setting — must survive the > 0 guards used for
    // context/ctx_cap, which would otherwise drop it.
    { id: 'architect', name: 'architect', model: '/models/gemma-2-2b', temperature: 0 },
    { id: 'n105', name: 'Hot', model: '/models/qwen-coder', temperature: 1.2, backend: 'llamacpp' },
  ];
  const r = buildDeployRoster(roles, nodes, roleModels, catalog);
  expect(r.agentOverrides.architect).toEqual({ temperature: 0 });
  expect(r.agentOverrides.Hot).toEqual({ temperature: 1.2 });
  expect(r.roles.find((x) => x.name === 'Hot')).toMatchObject({ temperature: 1.2 });
});

test('new node without an explicit context gets the default context (never undefined)', () => {
  // Regression: a synthesized node with no context produced a payload agent
  // lacking "context", which crashed the proxy (operator[] on a missing key).
  const nodes = [{ id: 'n104', name: 'Vllm1', model: '/models/qwen-coder', backend: 'vllm' }];
  const r = buildDeployRoster(roles, nodes, roleModels, catalog);
  const synth = r.roles.find((x) => x.name === 'Vllm1');
  expect(synth.context).toBe(4096);
});

test('only graph nodes are selected — a role dropped from the graph is not spawned', () => {
  const r = buildDeployRoster(roles, [], roleModels, catalog);
  expect(r.selected.size).toBe(0);
});
