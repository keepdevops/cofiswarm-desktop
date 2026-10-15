import { autotuneContexts, autofillContexts } from './coordinatorAutotune';
import { computeRiskEstimate, RAM_WARN_RATIO } from '../../components/SwarmConfig.risk';
import { REASON_ALREADY_UNDER, REASON_MAP_NOT_IN, REASON_NO_SMALLER } from './coordinatorAutotuneGate';
import { readHostMemoryMap, fittingRoster, growUntilOver, explainPlan } from './autotuneMapFixture';

const MAP = readHostMemoryMap();

// Re-derive the projection the same way the solver does, so tests assert against
// the real oracle rather than hand-computed GB.
function project(agents, models, hostMemory = null) {
  const roles = agents.map((a) => ({
    name: a.name, model: a.model, engine: a.backend, context: a.context, ctx_cap: a.ctx_cap,
  }));
  const selected = new Set(agents.map((a) => a.name));
  const roleModels = Object.fromEntries(agents.filter((a) => a.model).map((a) => [a.name, a.model]));
  return computeRiskEstimate(roles, selected, roleModels, models, hostMemory, null, []);
}

const apply = (agents, tuned) => agents.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a));

const mkAgents = (defs) => defs.map((d, i) => ({
  id: `n${i}`, name: d.name, model: d.model, backend: d.backend || 'llama', context: d.context,
}));

describe('autotuneContexts', () => {
  test('already under budget → no-op against the live map', () => {
    const { agents, models } = fittingRoster();
    const r = autotuneContexts({ agents, models, hostMemory: MAP });
    if (!r.alreadyUnder || r.reason !== REASON_ALREADY_UNDER) {
      throw new Error(`expected alreadyUnder\n${explainPlan(r, MAP)}`);
    }
    expect(Object.keys(r.tuned)).toHaveLength(0);
  });

  test('map not in yet does not plan against the fallback total', () => {
    const { agents, models } = fittingRoster();
    const r = autotuneContexts({ agents, models, hostMemory: null });
    expect(r.reason).toBe(REASON_MAP_NOT_IN);
    expect(r.ramTotalGb).toBeNull();
    expect(Object.keys(r.tuned)).toHaveLength(0);
  });

  test('roster scaled past the live map tunes back under the target', () => {
    const { agents, models } = growUntilOver(MAP);
    const before = project(agents, models, MAP);
    expect(before.totalRamGb).toBeGreaterThan(before.ramTotalGb * RAM_WARN_RATIO);

    const r = autotuneContexts({ agents, models, hostMemory: MAP });
    if (!r.feasible || Object.keys(r.tuned).length === 0) {
      throw new Error(`expected a non-empty plan\n${explainPlan(r, MAP)}`);
    }
    expect(r.alreadyUnder).toBe(false);

    // Every tuned context is a lowered multiple of 256, >= 1024.
    for (const { context } of Object.values(r.tuned)) {
      expect(context % 256).toBe(0);
      expect(context).toBeGreaterThanOrEqual(1024);
      expect(context).toBeLessThan(90000);
    }
    // All agents in the (single) group get the SAME lowered context.
    const ctxs = new Set(Object.values(r.tuned).map((t) => t.context));
    expect(ctxs.size).toBe(1);

    // Independent re-projection of the applied roster is within target.
    const after = project(apply(agents, r.tuned), models, MAP);
    expect(after.totalRamGb).toBeLessThanOrEqual(before.ramTotalGb * RAM_WARN_RATIO + 1e-6);
    expect(after.blockedGroups.length).toBe(0);
  });

  test('no smaller model is distinct from already under', () => {
    const models = [{
      path: '/scan/only-model.gguf', backend: 'llama', size_bytes: MAP.total_gb * 1e9,
    }];
    const agents = mkAgents([{ name: 'a0', model: models[0].path, context: 2048 }]);
    const r = autotuneContexts({ agents, models, hostMemory: MAP });
    expect(r.reason).toBe(REASON_NO_SMALLER);
    expect(r.feasible).toBe(false);
    expect(r.alreadyUnder).toBe(false);
    expect(r.advice.length).toBeGreaterThan(0);
    expect(Object.keys(r.tuned)).toHaveLength(0);
  });

  // Regression: on a 12 GB host the flat 6 GB OS floor was larger than the
  // machine's real usage, so fixedGb (floor + weights) exceeded the WARN target
  // before any KV was counted and the solver bailed at the weight-bound branch —
  // "auto-tune does nothing on 12 GB". The floor is host-relative now.
  test('12 GB host with a live low-usage reading tunes instead of bailing', () => {
    const hostMemory = { ok: true, total_gb: 11.4, used_gb: 2.1, free_gb: 9.3 };
    // A smaller model is in the catalog: under the corrected KV rates 3×8B on a
    // 12 GB host is genuinely weight-bound, so the plan comes from context
    // tuning AND the downgrade lever together. Either way the point stands —
    // auto-tune returns a plan where it used to return nothing.
    const models = [
      { path: '/m/llama-8b.gguf', backend: 'llama', size_bytes: 4.5e9 },
      { path: '/m/llama-3b.gguf', backend: 'llama', size_bytes: 2.0e9 },
    ];
    const agents = mkAgents([0, 1, 2].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 32768,
    })));

    const before = computeRiskEstimate(
      agents.map((a) => ({ name: a.name, model: a.model, engine: a.backend, context: a.context })),
      new Set(agents.map((a) => a.name)),
      Object.fromEntries(agents.map((a) => [a.name, a.model])),
      models, hostMemory, null, []);
    // The baseline tracks the host's real 2.1 GB usage via the floor, not 6 GB.
    expect(before.baselineGb).toBeLessThan(6);
    expect(before.osFloorGb).toBeCloseTo(11.4 * 0.3, 5);
    // Starts over budget (so there IS something to tune) …
    expect(before.totalRamGb).toBeGreaterThan(before.ramTotalGb * RAM_WARN_RATIO);
    // … but the fixed cost now leaves KV budget to spend. At the old flat 6 GB
    // floor this sum was 10.5 GB against an 8.9 GB target — the bail condition.
    expect(before.baselineGb + before.modelWeightRamGb)
      .toBeLessThan(before.ramTotalGb * RAM_WARN_RATIO);

    const r = autotuneContexts({ agents, models, hostMemory });
    expect(r.feasible).toBe(true);
    expect(Object.keys(r.tuned).length).toBeGreaterThan(0);
    expect(r.afterGb).toBeLessThanOrEqual(r.targetGb + 1e-6);
    expect(r.ramTotalGb).toBeCloseTo(11.4, 5);
  });

  // ── Weight-bound rosters are fitted by downgrading models (was: dead end) ──
  describe('weight-bound → model downgrade', () => {
    const CATALOG = [
      { path: '/m/gemma-9b.gguf', backend: 'llama', size_bytes: 5.8e9 },
      { path: '/m/llama-8b.gguf', backend: 'llama', size_bytes: 4.9e9 },
      { path: '/m/llama-3b.gguf', backend: 'llama', size_bytes: 2.0e9 },
      { path: '/m/llama-1b.gguf', backend: 'llama', size_bytes: 0.8e9 },
    ];
    const hostMemory = { ok: true, total_gb: 11.4, used_gb: 2.1, free_gb: 9.3 };
    // Two heavy groups: ~10.7 GB of weights alone against an ~8.9 GB target, so
    // context tuning cannot reach the budget no matter how far it lowers.
    const heavyAgents = () => mkAgents([
      { name: 'a0', model: '/m/gemma-9b.gguf', context: 8192 },
      { name: 'a1', model: '/m/llama-8b.gguf', context: 8192 },
    ]);

    test('swaps heavy groups down and returns a feasible plan', () => {
      const agents = heavyAgents();
      const before = computeRiskEstimate(
        agents.map((a) => ({ name: a.name, model: a.model, engine: a.backend, context: a.context })),
        new Set(agents.map((a) => a.name)),
        Object.fromEntries(agents.map((a) => [a.name, a.model])),
        CATALOG, hostMemory, null, []);
      // Precondition: weight-bound (weights alone blow the target).
      expect(before.modelWeightRamGb).toBeGreaterThan(before.ramTotalGb * RAM_WARN_RATIO);

      const r = autotuneContexts({ agents, models: CATALOG, hostMemory });
      expect(r.feasible).toBe(true);
      expect(r.modelSwapCount).toBeGreaterThan(0);

      // At least one agent is moved to a strictly smaller model.
      const swapped = Object.values(r.tuned).filter((t) => t.model);
      expect(swapped.length).toBeGreaterThan(0);

      // The plan actually fits when applied — re-projected independently.
      const after = computeRiskEstimate(
        apply(agents, r.tuned).map((a) => ({
          name: a.name, model: a.model, engine: a.backend, context: a.context,
        })),
        new Set(agents.map((a) => a.name)),
        Object.fromEntries(apply(agents, r.tuned).map((a) => [a.name, a.model])),
        CATALOG, hostMemory, null, []);
      expect(after.totalRamGb).toBeLessThanOrEqual(r.targetGb + 1e-6);
      expect(after.modelWeightRamGb).toBeLessThan(before.modelWeightRamGb);
    });

    test('every swapped group is named in the plan table (never applied unseen)', () => {
      const r = autotuneContexts({ agents: heavyAgents(), models: CATALOG, hostMemory });
      const rows = r.perGroupChanges.filter((c) => c.toModel);
      expect(rows.length).toBe(r.modelSwapCount);
      for (const row of rows) {
        expect(row.fromModel).toBeTruthy();
        expect(row.toModel).toBeTruthy();
        expect(row.toModel).not.toBe(row.fromModel);
      }
    });

    test('does not mutate the caller roster', () => {
      const agents = heavyAgents();
      const snapshot = JSON.stringify(agents);
      autotuneContexts({ agents, models: CATALOG, hostMemory });
      expect(JSON.stringify(agents)).toBe(snapshot);
    });

    test('never swaps across engines', () => {
      const mixed = [
        { path: '/m/big-mlx', backend: 'mlx', size_bytes: 9e9 },
        { path: '/m/llama-1b.gguf', backend: 'llama', size_bytes: 0.8e9 },
      ];
      const agents = mkAgents([
        { name: 'm0', model: '/m/big-mlx', backend: 'mlx', context: 8192 },
      ]);
      const r = autotuneContexts({ agents, models: mixed, hostMemory });
      // The only smaller model is a llama GGUF — an MLX group cannot take it.
      for (const t of Object.values(r.tuned)) expect(t.model).toBeUndefined();
      expect(r.modelSwapCount || 0).toBe(0);
    });

    test('no smaller model available → infeasible with exhausted-swap advice', () => {
      const onlyBig = [{ path: '/m/gemma-9b.gguf', backend: 'llama', size_bytes: 5.8e9 }];
      const agents = mkAgents([0, 1].map((i) => ({
        name: `a${i}`, model: '/m/gemma-9b.gguf', context: 8192,
      })));
      const r = autotuneContexts({ agents, models: onlyBig, hostMemory });
      expect(r.feasible).toBe(false);
      expect(r.advice.length).toBeGreaterThan(0);
      expect(Object.keys(r.tuned)).toHaveLength(0);
    });
  });

  test('MLX group is tuned using its own KV rate', () => {
    const models = [{ path: '/m/llama-8b-mlx', backend: 'mlx', size_bytes: 2e9 }];
    const agents = mkAgents([0, 1, 2].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b-mlx', backend: 'mlx', context: 120000,
    })));
    const before = project(agents, models, MAP);
    const r = autotuneContexts({ agents, models, hostMemory: MAP });
    if (r.alreadyUnder) {
      expect(r.reason).toBe(REASON_ALREADY_UNDER);
      expect(Object.keys(r.tuned)).toHaveLength(0);
      return;
    }
    const after = project(apply(agents, r.tuned), models, MAP);
    expect(after.totalRamGb).toBeLessThanOrEqual(before.totalRamGb);
  });
});

describe('autofillContexts', () => {
  const withCap = (defs) => mkAgents(defs).map((a, i) => ({ ...a, ctx_cap: defs[i].ctx_cap }));

  test('raises context to use headroom and stays under target; idempotent', () => {
    const models = [{ path: '/m/gemma-2b.gguf', backend: 'llama', size_bytes: 1e9 }];
    const agents = mkAgents([{ name: 'a', model: '/m/gemma-2b.gguf', context: 2048 }]);
    const before = project(agents, models, MAP);

    const r = autofillContexts({ agents, models, hostMemory: MAP });
    // Something grew, and every filled context is a raised multiple of 256.
    expect(Object.keys(r.tuned).length).toBeGreaterThan(0);
    for (const { context } of Object.values(r.tuned)) {
      expect(context % 256).toBe(0);
      expect(context).toBeGreaterThan(2048);
    }
    // Re-projection of the applied roster is still under the WARN budget.
    const filled = apply(agents, r.tuned);
    const after = project(filled, models, MAP);
    expect(after.totalRamGb).toBeLessThanOrEqual(before.ramTotalGb * RAM_WARN_RATIO + 1e-6);

    // Idempotent: a filled roster has no further headroom to hand back.
    const again = autofillContexts({ agents: filled, models, hostMemory: MAP });
    expect(Object.keys(again.tuned)).toHaveLength(0);
  });

  test('never fills past ctx_cap / slots (no proxy truncation)', () => {
    const models = [{ path: '/m/llama-8b.gguf', backend: 'llama', size_bytes: 1e9 }];
    const agents = withCap([0, 1].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 1024, ctx_cap: 8192,
    })));
    const slots = agents.length;
    const r = autofillContexts({ agents, models, hostMemory: MAP });
    expect(Object.keys(r.tuned).length).toBeGreaterThan(0);
    for (const { context } of Object.values(r.tuned)) {
      expect(context).toBeLessThanOrEqual(8192 / slots); // per-agent ceiling
      expect(context * slots).toBeLessThanOrEqual(8192);  // total <= ctx_cap
    }
  });

  test('over-budget roster is left untouched (down-tune owns it)', () => {
    const grown = growUntilOver(MAP);
    const before = project(grown.agents, grown.models, MAP);
    expect(before.totalRamGb).toBeGreaterThan(before.ramTotalGb * RAM_WARN_RATIO);
    const r = autofillContexts({ agents: grown.agents, models: grown.models, hostMemory: MAP });
    expect(Object.keys(r.tuned)).toHaveLength(0);
  });

  test('fewer agents on a shared model yields more context per survivor', () => {
    const models = [{ path: '/m/llama-8b.gguf', backend: 'llama', size_bytes: 1e9 }];
    const cap = { ctx_cap: 65536 };
    const three = withCap([0, 1, 2].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 1024, ...cap })));
    const two = withCap([0, 1].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 1024, ...cap })));

    const ctx3 = Object.values(autofillContexts({ agents: three, models, hostMemory: MAP }).tuned)[0]?.context ?? 1024;
    const ctx2 = Object.values(autofillContexts({ agents: two, models, hostMemory: MAP }).tuned)[0]?.context ?? 1024;
    expect(ctx2).toBeGreaterThan(ctx3); // dropping an agent gives survivors more
  });
});
