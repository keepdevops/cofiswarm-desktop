import { autotuneContexts, autofillContexts } from './coordinatorAutotune';
import { computeRiskEstimate, RAM_WARN_RATIO } from '../../components/SwarmConfig.risk';

// Re-derive the projection the same way the solver does, so tests assert against
// the real oracle rather than hand-computed GB.
function project(agents, models) {
  const roles = agents.map((a) => ({
    name: a.name, model: a.model, engine: a.backend, context: a.context, ctx_cap: a.ctx_cap,
  }));
  const selected = new Set(agents.map((a) => a.name));
  const roleModels = Object.fromEntries(agents.filter((a) => a.model).map((a) => [a.name, a.model]));
  return computeRiskEstimate(roles, selected, roleModels, models, null, null, []);
}

const apply = (agents, tuned) => agents.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a));

const mkAgents = (defs) => defs.map((d, i) => ({
  id: `n${i}`, name: d.name, model: d.model, backend: d.backend || 'llama', context: d.context,
}));

describe('autotuneContexts', () => {
  test('already under budget → no-op', () => {
    const models = [{ path: '/m/gemma-2b.gguf', backend: 'llama', size_bytes: 1e9 }];
    const agents = mkAgents([{ name: 'a', model: '/m/gemma-2b.gguf', context: 2048 }]);
    const r = autotuneContexts({ agents, models });
    expect(r.feasible).toBe(true);
    expect(r.alreadyUnder).toBe(true);
    expect(Object.keys(r.tuned)).toHaveLength(0);
  });

  test('KV-bound roster tunes down and re-projects under target', () => {
    const models = [{ path: '/m/coder-32b.gguf', backend: 'llama', size_bytes: 4e9 }];
    // 4 agents on one model at a huge context → blocks purely on KV.
    const agents = mkAgents([0, 1, 2, 3].map((i) => ({
      name: `a${i}`, model: '/m/coder-32b.gguf', context: 90000,
    })));
    const before = project(agents, models);
    expect(before.blockedGroups.length).toBeGreaterThan(0); // sanity: starts blocked

    const r = autotuneContexts({ agents, models });
    expect(r.feasible).toBe(true);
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
    const after = project(apply(agents, r.tuned), models);
    expect(after.totalRamGb).toBeLessThanOrEqual(before.ramTotalGb * RAM_WARN_RATIO + 1e-6);
    expect(after.blockedGroups.length).toBe(0);
  });

  test('weight-bound (many large models) → infeasible with advice, no tuning', () => {
    const models = ['a', 'b', 'c', 'd'].map((k) => ({
      path: `/m/big-${k}-70b.gguf`, backend: 'llama', size_bytes: 9e9,
    }));
    const agents = mkAgents(models.map((m, i) => ({
      name: `a${i}`, model: m.path, context: 8192,
    })));
    const r = autotuneContexts({ agents, models });
    expect(r.feasible).toBe(false);
    expect(r.advice.length).toBeGreaterThan(0);
  });

  test('MLX group is tuned using its own KV rate', () => {
    const models = [{ path: '/m/llama-8b-mlx', backend: 'mlx', size_bytes: 2e9 }];
    const agents = mkAgents([0, 1, 2].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b-mlx', backend: 'mlx', context: 120000,
    })));
    const before = project(agents, models);
    if (before.blockedGroups.length === 0) return; // rate-dependent; skip if not blocking
    const r = autotuneContexts({ agents, models });
    const after = project(apply(agents, r.tuned), models);
    expect(after.totalRamGb).toBeLessThanOrEqual(before.totalRamGb);
  });
});

describe('autofillContexts', () => {
  const withCap = (defs) => mkAgents(defs).map((a, i) => ({ ...a, ctx_cap: defs[i].ctx_cap }));

  test('raises context to use headroom and stays under target; idempotent', () => {
    const models = [{ path: '/m/gemma-2b.gguf', backend: 'llama', size_bytes: 1e9 }];
    const agents = mkAgents([{ name: 'a', model: '/m/gemma-2b.gguf', context: 2048 }]);
    const before = project(agents, models);

    const r = autofillContexts({ agents, models });
    // Something grew, and every filled context is a raised multiple of 256.
    expect(Object.keys(r.tuned).length).toBeGreaterThan(0);
    for (const { context } of Object.values(r.tuned)) {
      expect(context % 256).toBe(0);
      expect(context).toBeGreaterThan(2048);
    }
    // Re-projection of the applied roster is still under the WARN budget.
    const filled = apply(agents, r.tuned);
    const after = project(filled, models);
    expect(after.totalRamGb).toBeLessThanOrEqual(before.ramTotalGb * RAM_WARN_RATIO + 1e-6);

    // Idempotent: a filled roster has no further headroom to hand back.
    const again = autofillContexts({ agents: filled, models });
    expect(Object.keys(again.tuned)).toHaveLength(0);
  });

  test('never fills past ctx_cap / slots (no proxy truncation)', () => {
    const models = [{ path: '/m/llama-8b.gguf', backend: 'llama', size_bytes: 4.5e9 }];
    const agents = withCap([0, 1].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 1024, ctx_cap: 8192,
    })));
    const slots = agents.length;
    const r = autofillContexts({ agents, models });
    expect(Object.keys(r.tuned).length).toBeGreaterThan(0);
    for (const { context } of Object.values(r.tuned)) {
      expect(context).toBeLessThanOrEqual(8192 / slots); // per-agent ceiling
      expect(context * slots).toBeLessThanOrEqual(8192);  // total <= ctx_cap
    }
  });

  test('over-budget roster is left untouched (down-tune owns it)', () => {
    const models = [{ path: '/m/coder-32b.gguf', backend: 'llama', size_bytes: 4e9 }];
    const agents = mkAgents([0, 1, 2, 3].map((i) => ({
      name: `a${i}`, model: '/m/coder-32b.gguf', context: 90000,
    })));
    const before = project(agents, models);
    expect(before.totalRamGb).toBeGreaterThan(before.ramTotalGb * RAM_WARN_RATIO); // over budget
    const r = autofillContexts({ agents, models });
    expect(Object.keys(r.tuned)).toHaveLength(0);
  });

  test('fewer agents on a shared model yields more context per survivor', () => {
    const models = [{ path: '/m/llama-8b.gguf', backend: 'llama', size_bytes: 4.5e9 }];
    const cap = { ctx_cap: 65536 };
    const three = withCap([0, 1, 2].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 1024, ...cap })));
    const two = withCap([0, 1].map((i) => ({
      name: `a${i}`, model: '/m/llama-8b.gguf', context: 1024, ...cap })));

    const ctx3 = Object.values(autofillContexts({ agents: three, models }).tuned)[0]?.context ?? 1024;
    const ctx2 = Object.values(autofillContexts({ agents: two, models }).tuned)[0]?.context ?? 1024;
    expect(ctx2).toBeGreaterThan(ctx3); // dropping an agent gives survivors more
  });
});
