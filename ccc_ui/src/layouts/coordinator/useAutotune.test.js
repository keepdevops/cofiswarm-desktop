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
import { REASON_ALREADY_UNDER, REASON_MAP_NOT_IN, canApplyAutotune, memoryMapReady } from './coordinatorAutotuneGate';
import { readHostMemoryMap, fittingRoster, growUntilOver, explainPlan } from './autotuneMapFixture';

const MAP = readHostMemoryMap();
const FIT = fittingRoster();
const OVER = growUntilOver(MAP);
const MODELS = [
  ...FIT.models,
  { path: '/scan/coder-32b.gguf', name: 'coder-32b', backend: 'llama', size_bytes: 1e9 },
];
const NO_DEPLOYED = [];

const overBudgetRoster = () => OVER.agents.map((a) => ({ ...a }));

// Harness: owns `agents` the way CoordinatorLayout does, so setAgents writes are
// visible to the next render exactly as in the real component.
function useHarness(initialAgents, models, hostMemory) {
  const [agents, setAgents] = useState(initialAgents);
  const api = useAutotune({
    agents, setAgents, models, hostMemory, activeMode: null, deployedAgents: NO_DEPLOYED,
  });
  return { agents, setAgents, ...api };
}

const render = (agents, models = OVER.models, hostMemory = MAP) => renderHook(
  ({ m }) => useHarness(agents, m, hostMemory),
  { initialProps: { m: models } },
);

describe('tunedPlan is only ever written by an explicit apply', () => {
  test('an over-budget roster produces a plan but does NOT latch it', () => {
    const { result } = render(overBudgetRoster(), OVER.models, MAP);
    const plan = result.current.autotune;
    if (!plan.feasible || Object.keys(plan.tuned || {}).length === 0) {
      throw new Error(`expected a plan over the live map\n${explainPlan(plan, MAP)}`);
    }
    expect(plan.feasible).toBe(true);
    expect(Object.keys(plan.tuned).length).toBeGreaterThan(0);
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

  test('a roster that fits the map is alreadyUnder and Apply stays off', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    const { result } = render(FIT.agents, FIT.models, MAP);
    const plan = result.current.autotune;
    if (!plan.alreadyUnder || plan.reason !== REASON_ALREADY_UNDER) {
      throw new Error(`expected alreadyUnder\n${explainPlan(plan, MAP)}`);
    }
    const agentsBefore = result.current.agents;
    act(() => { result.current.applyAutotune(); });
    expect(result.current.tunedPlan).toBeNull();
    expect(result.current.agents).toBe(agentsBefore);
    expect(canApplyAutotune(result.current.autotune, memoryMapReady(MAP))).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    info.mock.calls.forEach((call) => expect(String(call[0])).toContain(REASON_ALREADY_UNDER));
    warn.mockRestore();
    error.mockRestore();
    info.mockRestore();
  });

  test('map not in yet produces no plan and refuses edits', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = render(FIT.agents, FIT.models, null);
    const plan = result.current.autotune;
    expect(plan.reason).toBe(REASON_MAP_NOT_IN);
    expect(plan.ramTotalGb).toBeNull();
    expect(Object.keys(plan.tuned)).toHaveLength(0);
    expect(canApplyAutotune(result.current.autotune, memoryMapReady(null))).toBe(false);
    act(() => { result.current.editProposal('n0', 'context', 2048); });
    act(() => { result.current.appendProposal('n0'); });
    expect(Object.keys(result.current.autotune.tuned)).toHaveLength(0);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('tunedPlan invalidation', () => {
  const applied = () => {
    const h = render(overBudgetRoster(), OVER.models, MAP);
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
    const { result, rerender } = render(overBudgetRoster(), OVER.models, MAP);
    act(() => { result.current.applyAutotune(); });
    expect(result.current.tunedPlan).not.toBeNull();
    act(() => { rerender({ m: OVER.models.slice(0, -1) }); });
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
    { ...FIT.agents[0], ctx_cap: 16384 },
    { id: 'n1', name: 'a1', model: FIT.models[0].path, backend: 'llama', context: 2048, ctx_cap: 16384 },
  ]);

  test('fills on mount when there is headroom', () => {
    const { result } = render(roomy(), FIT.models, MAP);
    expect(result.current.agents[0].context).toBeGreaterThan(2048);
  });

  test('re-fills when an agent is deleted (more context per survivor)', () => {
    const { result } = render(roomy(), FIT.models, MAP);
    const filled = result.current.agents[0].context;
    act(() => { result.current.setAgents((list) => list.filter((a) => a.id !== 'n1')); });
    expect(result.current.agents[0].context).toBeGreaterThan(filled);
  });

  test('re-fills when a model is swapped — the old name-only key missed this', () => {
    // A modest host so MEMORY is the binding constraint, not ceilingForGroup's
    // 65536 clamp: a ceiling-bound agent is already maxed out and a swap could
    // not move it either way, which would prove nothing about the trigger.
    const { result } = render([
      { id: 'n0', name: 'a0', model: '/scan/coder-32b.gguf', backend: 'llama', context: 2048, ctx_cap: 65536 },
    ], MODELS, MAP);
    const filled = result.current.agents[0].context;
    expect(filled).toBeGreaterThan(2048); // sanity: the mount fill ran
    act(() => {
      result.current.setAgents((list) => list.map((a) => ({ ...a, model: FIT.models[0].path })));
    });
    // A 2B model carries a far lower per-token KV rate than a 32B one, so the
    // same budget buys much more context.
    expect(result.current.agents[0].context).toBeGreaterThan(filled);
  });

  test('a manual context edit is NOT clobbered by a re-fill', () => {
    // The invariant: fillSignature excludes `context`, so lowering it by hand
    // cannot re-trigger the solver that would raise it straight back.
    const { result } = render(roomy(), FIT.models, MAP);
    act(() => {
      result.current.setAgents((list) => list.map((a) => (
        a.id === 'n0' ? { ...a, context: 2048 } : a)));
    });
    expect(result.current.agents.find((a) => a.id === 'n0').context).toBe(2048);
  });

  test('a node drag does NOT re-trigger the fill', () => {
    const { result } = render(roomy(), FIT.models, MAP);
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
    const { result } = render(overBudgetRoster(), OVER.models, MAP);
    expect(result.current.agents[0].context).toBe(OVER.agents[0].context);
  });
});
