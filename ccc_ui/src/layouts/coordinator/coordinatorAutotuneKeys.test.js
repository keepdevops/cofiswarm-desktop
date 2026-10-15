/**
 * coordinatorAutotuneKeys — the invalidation contract for auto-tune.
 *
 * These assertions ARE the spec: which edits must drop the sticky plan, which
 * must re-run the auto-fill, and — critically — which must do neither. The
 * exclusions are as load-bearing as the inclusions: dragging a node must not
 * clear an applied tune table, and a manual context edit must not re-trigger a
 * fill that would clobber it.
 */
import {
  modelsSignature, fillSignature, planSignature, unknownModels,
} from './coordinatorAutotuneKeys';

const MODELS = [
  { path: '/m/qwen-7b.gguf', name: 'qwen-7b', backend: 'llama', size_bytes: 4e9 },
  { path: '/m/llama-3b.gguf', name: 'llama-3b', backend: 'llama', size_bytes: 2e9 },
];

const roster = () => ([
  { id: 'n1', name: 'architect', model: '/m/qwen-7b.gguf', backend: 'llama',
    context: 4096, ctx_cap: 16384, x: 10, y: 20, role: 'plan things', temperature: 0.2 },
  { id: 'n2', name: 'coder', model: '/m/llama-3b.gguf', backend: 'llama',
    context: 2048, ctx_cap: 8192, x: 200, y: 20, role: 'write code' },
]);

// A mutated copy, so each test states exactly the one edit it is about.
const edit = (id, patch) => roster().map((a) => (a.id === id ? { ...a, ...patch } : a));

describe('modelsSignature', () => {
  test('is order-independent', () => {
    expect(modelsSignature(MODELS)).toBe(modelsSignature([...MODELS].reverse()));
  });

  test('changes when a model is removed from the catalogue', () => {
    expect(modelsSignature(MODELS)).not.toBe(modelsSignature([MODELS[0]]));
  });

  test('changes when a model is re-quantised in place (same path, new size)', () => {
    const requantised = [{ ...MODELS[0], size_bytes: 1e9 }, MODELS[1]];
    expect(modelsSignature(MODELS)).not.toBe(modelsSignature(requantised));
  });

  test('tolerates null/empty input', () => {
    expect(modelsSignature(null)).toBe('');
    expect(modelsSignature([])).toBe('');
  });
});

describe('planSignature — what must DROP a sticky tune plan', () => {
  test.each([
    ['an agent is deleted', () => roster().slice(0, 1)],
    ['an agent is added', () => [...roster(), { id: 'n3', name: 'tester', model: '/m/llama-3b.gguf', backend: 'llama', context: 1024 }]],
    ['a model is swapped', () => edit('n1', { model: '/m/llama-3b.gguf' })],
    ['a context is edited', () => edit('n1', { context: 1024 })],
    ['a ctx_cap is edited', () => edit('n1', { ctx_cap: 4096 })],
    ['a backend is changed', () => edit('n1', { backend: 'mlx' })],
    ['flash_attn is toggled', () => edit('n1', { flash_attn: true })],
    ['an agent is renamed', () => edit('n1', { name: 'planner' })],
  ])('changes when %s', (_label, mutate) => {
    expect(planSignature(mutate(), MODELS)).not.toBe(planSignature(roster(), MODELS));
  });

  test('changes when the model catalogue changes', () => {
    expect(planSignature(roster(), [MODELS[0]])).not.toBe(planSignature(roster(), MODELS));
  });
});

describe('planSignature — what must NOT drop a sticky tune plan', () => {
  test('a node drag (x/y only) leaves the signature untouched', () => {
    const dragged = edit('n1', { x: 999, y: 888 });
    expect(planSignature(dragged, MODELS)).toBe(planSignature(roster(), MODELS));
  });

  test('editing the role prompt or temperature leaves it untouched', () => {
    const reprompted = edit('n1', { role: 'a completely different prompt', temperature: 1.5 });
    expect(planSignature(reprompted, MODELS)).toBe(planSignature(roster(), MODELS));
  });

  test('reordering the roster array leaves it untouched', () => {
    expect(planSignature([...roster()].reverse(), MODELS)).toBe(planSignature(roster(), MODELS));
  });
});

describe('fillSignature — the auto-fill trigger', () => {
  // The invariant documented on the fill effect: keyed on membership, NOT on
  // context values, so a user's manual context edit can never re-trigger the
  // fill and clobber itself.
  test('a manual context edit does NOT re-trigger the fill', () => {
    expect(fillSignature(edit('n1', { context: 1024 }), MODELS))
      .toBe(fillSignature(roster(), MODELS));
  });

  test('a node drag does NOT re-trigger the fill', () => {
    expect(fillSignature(edit('n1', { x: 999, y: 888 }), MODELS))
      .toBe(fillSignature(roster(), MODELS));
  });

  test.each([
    ['a model is swapped', () => edit('n1', { model: '/m/llama-3b.gguf' })],
    ['a backend is changed', () => edit('n1', { backend: 'mlx' })],
    ['a ctx_cap is raised', () => edit('n1', { ctx_cap: 32768 })],
    ['an agent is deleted', () => roster().slice(0, 1)],
  ])('re-triggers when %s', (_label, mutate) => {
    expect(fillSignature(mutate(), MODELS)).not.toBe(fillSignature(roster(), MODELS));
  });

  test('re-triggers when the model catalogue changes', () => {
    expect(fillSignature(roster(), [MODELS[0]])).not.toBe(fillSignature(roster(), MODELS));
  });
});

describe('unknownModels', () => {
  test('is empty for an empty catalogue — never false-alarms during boot', () => {
    expect(unknownModels(roster(), []).size).toBe(0);
    expect(unknownModels(roster(), null).size).toBe(0);
  });

  test('is empty when every agent resolves', () => {
    expect(unknownModels(roster(), MODELS).size).toBe(0);
  });

  test('identifies exactly the agents whose model left the catalogue', () => {
    const missing = unknownModels(roster(), [MODELS[0]]);
    expect([...missing]).toEqual(['n2']);
  });

  test('matches on name as well as path (static catalogue entries)', () => {
    const byName = [{ name: '/m/qwen-7b.gguf' }, { name: '/m/llama-3b.gguf' }];
    expect(unknownModels(roster(), byName).size).toBe(0);
  });

  test('ignores agents with no model set', () => {
    const noModel = [{ id: 'n9', name: 'blank', model: '' }];
    expect(unknownModels(noModel, MODELS).size).toBe(0);
  });
});
