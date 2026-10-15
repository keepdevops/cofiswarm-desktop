import { computeRiskEstimate } from './SwarmConfig.risk';
import { kvGbPer1kTokens } from './SwarmConfig.risk.helpers';

// The proxy boots each server with -c = context × slots, clamped to the MIN
// ctx_cap across the folded agents (default 65536 — PortGroup in
// proxy_configure_internal.h). The estimator must charge that clamped window,
// not the raw product, or it over-reports KV (11 × 4096 = 45056 vs 16384 real).
const MODEL = '/m/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf';
const MODELS = [{ path: MODEL, backend: 'llama', size_bytes: 4.9e9 }];

function estimate(roles) {
  const selected = new Set(roles.map((r) => r.name));
  const roleModels = Object.fromEntries(roles.map((r) => [r.name, MODEL]));
  return computeRiskEstimate(roles, selected, roleModels, MODELS);
}
const role = (i, extra = {}) => ({ name: `a${i}`, engine: 'llama', context: 4096, ...extra });
const rate = kvGbPer1kTokens(8, 'llama', false);

describe('computeRiskEstimate — ctx_cap clamps the KV window like the proxy', () => {
  it('clamps an 11-slot group to the agents\' ctx_cap', () => {
    const g = estimate(Array.from({ length: 11 }, (_, i) => role(i, { ctx_cap: 16384 }))).groups[0];
    expect(g.parallel).toBe(11);
    expect(g.rawCtx).toBe(16384);
    expect(g.kvGb).toBeCloseTo(16 * rate, 6);
    expect(g.kvRate).toBeCloseTo(rate, 6);
  });

  it('uses the MIN cap across folded agents; an agent without ctx_cap keeps the default', () => {
    const roles = Array.from({ length: 11 }, (_, i) => role(i, i === 0 ? {} : { ctx_cap: 16384 }));
    expect(estimate(roles).groups[0].rawCtx).toBe(16384);
  });

  it('falls back to the proxy default cap (65536) when no agent sets one', () => {
    const g = estimate(Array.from({ length: 20 }, (_, i) => role(i))).groups[0];
    expect(g.rawCtx).toBe(65536);
  });

  it('leaves an under-cap group untouched', () => {
    const g = estimate([role(0, { ctx_cap: 16384 }), role(1, { ctx_cap: 16384 })]).groups[0];
    expect(g.rawCtx).toBe(8192);
  });
});
