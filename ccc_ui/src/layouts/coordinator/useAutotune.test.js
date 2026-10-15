/**
 * useAutotune — plan lifetime and auto-fill triggering.
 *
 * The bug this hook was written for: the sticky `tunedPlan` used to latch the
 * moment a non-empty plan merely EXISTED, and nothing but Restore Defaults ever
 * cleared it. So deleting an agent flipped the advisor to a green
 * "Auto-tune applied — contexts lowered…" panel naming the agent that had just
 * been deleted, for a tune the user had never clicked. These tests pin both
 * halves: the plan is only ever written by an explicit apply, and it dies as
 * soon as the roster or catalogue drifts from what it was computed against.
 */
import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { useAutotune } from './useAutotune';

// A roomy host with a KV-bound roster: 4 agents on one model at a huge context,
// so the context solver (not the model-downgrade path) produces the plan. Mirrors
// the fixture in coordinatorAutotune.test.js.
const HOST = { ok: true, total_gb: 64, used_gb: 4 };
const MODELS = [
  { path: '/m/coder-32b.gguf', name: 'coder-32b', backend: 'llama', size_bytes: 4e9 },
  { path: '/m/gemma-2b.gguf', name: 'gemma-2b', backend: 'llama', size_bytes: 1e9 },
];
const NO_DEPLOYED = [];

const overBudgetRoster = () => [0, 1, 2, 3].map((i) => ({
  id: `n${i}`, name: `a${i}`, model: '/m/coder-32b.gguf', backend: 'llama',
  context: 90000, x: i * 100, y: 0, role: 'do work',
}));

// Harness: owns `agents` the way CoordinatorLayout does, so setAgents writes are
// visible to the next render exactly as in the real component.
function useHarness(initialAgents, models, hostMemory) {
  const [agents, setAgents] = useState(initialAgents);
  const api = useAutotune({
    agents, setAgents, models, hostMemory, activeMode: null, deployedAgents: NO_DEPLOYED,
  });
  return { agents, setAgents, ...api };
}

const render = (agents, models = MODELS, hostMemory = HOST) => renderHook(
  ({ m }) => useHarness(agents, m, hostMemory),
  { initialProps: { m: models } },
);

describe('tunedPlan is only ever written by an explicit apply', () => {
  test('an over-budget roster produces a plan but does NOT latch it', () => {
    const { result } = render(overBudgetRoster());
    // A real, applicable plan exists...
    expect(result.current.autotune.feasible).toBe(true);
    expect(Object.keys(result.current.autotune.tuned).length).toBeGreaterThan(0);
    // ...but nothing is stuck to the panel until the user clicks.
    expect(result.current.tunedPlan).toBeNull();
  });

  test('applying sets the plan and writes the tuned contexts', () => {
    const { result } = render(overBudgetRoster());
    const before = result.current.agents[0].context;

    act(() => { result.current.applyAutotune(); });

    expect(result.current.tunedPlan).not.toBeNull();
    expect(result.current.tunedPlan.perGroupChanges.length).toBeGreaterThan(0);
    expect(result.current.agents[0].context).toBeLessThan(before);
  });

  test('the plan survives its own setAgents write', () => {
    // The stamp describes the POST-apply roster; if it described the pre-apply
    // one the plan would invalidate itself on the very write that applied it.
    const { result } = render(overBudgetRoster());
    act(() => { result.current.applyAutotune(); });
    const applied = result.current.tunedPlan;
    expect(applied).not.toBeNull();
    // Force another render — the plan must still be there.
    act(() => { result.current.setAgents((list) => [...list]); });
    expect(result.current.tunedPlan).toBe(applied);
  });

  test('applying an empty plan warns and writes nothing', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const underBudget = [{ id: 'n0', name: 'a', model: '/m/gemma-2b.gguf', backend: 'llama', context: 2048 }];
    const { result } = render(underBudget);
    const agentsBefore = result.current.agents;

    act(() => { result.current.applyAutotune(); });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('empty plan'));
    expect(result.current.tunedPlan).toBeNull();
    expect(result.current.agents).toBe(agentsBefore);
    warn.mockRestore();
  });
});

describe('tunedPlan invalidation', () => {
  const applied = () => {
    const h = render(overBudgetRoster());
    act(() => { h.result.current.applyAutotune(); });
    expect(h.result.current.tunedPlan).not.toBeNull();
    return h;
  };

  test('deleting an agent drops the stale plan', () => {
    const { result } = applied();
    act(() => { result.current.setAgents((list) => list.filter((a) => a.id !== 'n0')); });
    expect(result.current.tunedPlan).toBeNull();
  });

  test('changing an agent model drops the stale plan', () => {
    const { result } = applied();
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, model: '/m/gemma-2b.gguf' } : a)));
    });
    expect(result.current.tunedPlan).toBeNull();
  });

  test('a manual context edit drops the stale plan', () => {
    const { result } = applied();
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, context: 1536 } : a)));
    });
    expect(result.current.tunedPlan).toBeNull();
  });

  test('dragging a node KEEPS the plan', () => {
    // x/y churn through setAgents on every drag frame; clearing the table for a
    // drag would make the feature unusable.
    const { result } = applied();
    const plan = result.current.tunedPlan;
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, x: 777, y: 555 } : a)));
    });
    expect(result.current.tunedPlan).toBe(plan);
  });

  test('a shrinking model catalogue drops the plan', () => {
    const { result, rerender } = render(overBudgetRoster());
    act(() => { result.current.applyAutotune(); });
    expect(result.current.tunedPlan).not.toBeNull();
    act(() => { rerender({ m: [MODELS[0]] }); });
    expect(result.current.tunedPlan).toBeNull();
  });

  test('clearTunedPlan drops it (Restore Defaults)', () => {
    const { result } = applied();
    act(() => { result.current.clearTunedPlan(); });
    expect(result.current.tunedPlan).toBeNull();
  });
});

describe('auto-fill triggering', () => {
  // A roster with headroom, so autofillContexts has something to hand back.
  const roomy = () => ([
    { id: 'n0', name: 'a0', model: '/m/gemma-2b.gguf', backend: 'llama', context: 2048, ctx_cap: 16384 },
    { id: 'n1', name: 'a1', model: '/m/gemma-2b.gguf', backend: 'llama', context: 2048, ctx_cap: 16384 },
  ]);

  test('fills on mount when there is headroom', () => {
    const { result } = render(roomy());
    expect(result.current.agents[0].context).toBeGreaterThan(2048);
  });

  test('re-fills when an agent is deleted (more context per survivor)', () => {
    const { result } = render(roomy());
    const filled = result.current.agents[0].context;
    act(() => { result.current.setAgents((list) => list.filter((a) => a.id !== 'n1')); });
    expect(result.current.agents[0].context).toBeGreaterThan(filled);
  });

  test('re-fills when a model is swapped — the old name-only key missed this', () => {
    // A modest host so MEMORY is the binding constraint, not ceilingForGroup's
    // 65536 clamp: a ceiling-bound agent is already maxed out and a swap could
    // not move it either way, which would prove nothing about the trigger.
    const { result } = render([
      { id: 'n0', name: 'a0', model: '/m/coder-32b.gguf', backend: 'llama', context: 2048, ctx_cap: 65536 },
    ], MODELS, { ok: true, total_gb: 24, used_gb: 2 });
    const filled = result.current.agents[0].context;
    expect(filled).toBeGreaterThan(2048); // sanity: the mount fill ran
    act(() => {
      result.current.setAgents((list) => list.map((a) => ({ ...a, model: '/m/gemma-2b.gguf' })));
    });
    // A 2B model carries a far lower per-token KV rate than a 32B one, so the
    // same budget buys much more context.
    expect(result.current.agents[0].context).toBeGreaterThan(filled);
  });

  test('a manual context edit is NOT clobbered by a re-fill', () => {
    // The invariant: fillSignature excludes `context`, so lowering it by hand
    // cannot re-trigger the solver that would raise it straight back.
    const { result } = render(roomy());
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, context: 2048 } : a)));
    });
    expect(result.current.agents.find((a) => a.id === 'n0').context).toBe(2048);
  });

  test('a node drag does NOT re-trigger the fill', () => {
    const { result } = render(roomy());
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, context: 2048, x: 42 } : a)));
    });
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, x: 99 } : a)));
    });
    expect(result.current.agents.find((a) => a.id === 'n0').context).toBe(2048);
  });

  test('an over-budget roster is left to down-tune, not filled', () => {
    const { result } = render(overBudgetRoster());
    expect(result.current.agents[0].context).toBe(90000);
  });
});
