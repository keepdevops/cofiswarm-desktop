// Tier configs must actually fit the host they name. swarm-config-12gb.json is
// the smallest supported tier (CPU-only Linux boxes and 12 GB VMs), so it is the
// one most easily invalidated by a model bump — assert its projection against
// the real estimator rather than trusting the `_ram_tier` prose.
import tier12 from '../../../swarm-config-12gb.json';
import { computeRiskEstimate, RAM_BLOCK_RATIO, resolveOsFloorGb } from './SwarmConfig.risk';
import { kvGbPer1kTokens, serverOverheadGb } from './SwarmConfig.risk.helpers';

// A 12 GB host at rest, as /api/memory reports it (11.4 GiB usable of "12 GB").
const HOST_12GB = { ok: true, total_gb: 11.4, used_gb: 2.1, free_gb: 9.3 };

// Real on-disk sizes for the two models this tier ships.
const MODELS = [
  { path: '/opt/matrix/models/small/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    name: 'Llama-3.2-3B', backend: 'llama', size_bytes: 2019377696 },
  { path: '/opt/matrix/models/small/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    name: 'Llama-3.2-1B', backend: 'llama', size_bytes: 807694464 },
];

const project = (config, hostMemory) => {
  const roles = config.agents.map((a) => ({
    name: a.name, model: a.model, engine: 'llama', context: a.context,
  }));
  return computeRiskEstimate(
    roles, new Set(roles.map((r) => r.name)),
    Object.fromEntries(config.agents.map((a) => [a.name, a.model])),
    MODELS, hostMemory, null, []);
};

// The rate table is the thing most easily "tidied" back into being wrong, so
// pin it against a real llama-server rather than against itself.
describe('kvGbPer1kTokens — measured against live servers', () => {
  // Measured on live llama-servers on an 11.4 GB Linux host, read from
  // /proc/<pid>/smaps_rollup "Anonymous" — NOT RSS. RSS includes the mmap'd
  // GGUF, which the kernel reclaims under pressure (it fell 5.03 → 4.05 GB
  // mid-session on an idle server), so RSS cannot separate KV from weights.
  // Anonymous is exactly the KV + compute-buffer memory this model predicts.
  const cases = [
    { label: '3B, 16384 ctx, 8 slots, f16',  sizeB: 3, ctx: 16384, slots: 8, flash: false, measuredGb: 2.84 },
    { label: '3B, 16384 ctx, 8 slots, q8_0', sizeB: 3, ctx: 16384, slots: 8, flash: true,  measuredGb: 2.26 },
    { label: '1B, 2048 ctx, 1 slot, f16',    sizeB: 1, ctx: 2048,  slots: 1, flash: false, measuredGb: 0.57 },
    { label: '1B, 2048 ctx, 1 slot, q8_0',   sizeB: 1, ctx: 2048,  slots: 1, flash: true,  measuredGb: 0.53 },
  ];

  it.each(cases)('$label lands within 0.2 GB of measured', ({ sizeB, ctx, slots, flash, measuredGb }) => {
    const predicted = (ctx / 1024) * kvGbPer1kTokens(sizeB, 'llama', flash) + serverOverheadGb(slots);
    expect(Math.abs(predicted - measuredGb)).toBeLessThan(0.2);
  });

  it('is monotonic in model size', () => {
    const rates = [1, 3, 8, 14, 22, 70].map((b) => kvGbPer1kTokens(b, 'llama'));
    for (let i = 1; i < rates.length; i++) expect(rates[i]).toBeGreaterThanOrEqual(rates[i - 1]);
  });

  it('charges vLLM more than llama for the same model (paged pool overhead)', () => {
    expect(kvGbPer1kTokens(8, 'vllm')).toBeGreaterThan(kvGbPer1kTokens(8, 'llama'));
  });

  it('unknown size is charged conservatively, not cheaply', () => {
    expect(kvGbPer1kTokens(null, 'llama')).toBeGreaterThanOrEqual(kvGbPer1kTokens(7, 'llama'));
  });

  it('flash_attn cuts the llama rate (q8_0 cache) but not MLX or vLLM', () => {
    const f16 = kvGbPer1kTokens(8, 'llama', false);
    expect(kvGbPer1kTokens(8, 'llama', true)).toBeLessThan(f16);
    expect(kvGbPer1kTokens(8, 'llama', true)).toBeGreaterThan(f16 * 0.4); // q8_0, not free
    expect(kvGbPer1kTokens(8, 'mlx', true)).toBe(kvGbPer1kTokens(8, 'mlx', false));
    expect(kvGbPer1kTokens(8, 'vllm', true)).toBe(kvGbPer1kTokens(8, 'vllm', false));
  });

  it('one agent asking for flash_attn applies it to the whole folded server', () => {
    // Mirrors merge_group: it is a per-server flag, not per-agent.
    const roles = [
      { name: 'a', model: MODELS[0].path, engine: 'llama', context: 2048, flash_attn: true },
      { name: 'b', model: MODELS[0].path, engine: 'llama', context: 2048 },
    ];
    const withFlash = computeRiskEstimate(
      roles, new Set(['a', 'b']),
      { a: MODELS[0].path, b: MODELS[0].path }, MODELS, HOST_12GB, null, []);
    const without = computeRiskEstimate(
      roles.map(({ flash_attn, ...r }) => r), new Set(['a', 'b']),
      { a: MODELS[0].path, b: MODELS[0].path }, MODELS, HOST_12GB, null, []);
    expect(withFlash.groups).toHaveLength(1);
    expect(withFlash.totalKvGb).toBeLessThan(without.totalKvGb);
  });
});

describe('swarm-config-12gb.json', () => {
  it('every agent carries the keys the proxy configure route requires', () => {
    expect(tier12.agents.length).toBeGreaterThan(0);
    for (const a of tier12.agents) {
      expect(typeof a.name).toBe('string');
      expect(typeof a.model).toBe('string');
      expect(Number.isInteger(a.context)).toBe(true);
      expect(a.context).toBeGreaterThan(0);
      expect(typeof a.system_prompt).toBe('string');
      expect(Number.isInteger(a.port)).toBe(true);
    }
    expect(tier12.coordinator.port).toBe(8000);
  });

  it('ships CPU-first defaults (no GPU offload assumed)', () => {
    for (const a of tier12.agents) expect(a.gpu_layers).toBe(0);
  });

  it('uses only the 3B/1B tier models — nothing an 8B+ bump could sneak in', () => {
    const paths = new Set(tier12.agents.map((a) => a.model));
    expect([...paths].sort()).toEqual(MODELS.map((m) => m.path).sort());
  });

  it('folds onto exactly two llama-server instances', () => {
    // The proxy keys llama groups by model path alone, so distinct models are
    // the instance count regardless of the configured ports.
    const est = project(tier12, HOST_12GB);
    expect(est.groups).toHaveLength(2);
    expect(est.modelWeightRamGb).toBeLessThan(3);
  });

  it('stays clear of the OOM block line on a 12 GB host', () => {
    const est = project(tier12, HOST_12GB);
    // NOT asserting LOW. Under the corrected KV rates this projects ~9.7 GB and
    // bands MEDIUM ("elevated pressure — watch for slowdowns"), which for nine
    // agents on a 12 GB CPU box is a fair description. What must hold is that it
    // is never launch-blocked.
    expect(est.band.id).not.toBe('high');
    expect(est.totalRamGb).toBeLessThan(est.ramTotalGb * RAM_BLOCK_RATIO);
    expect(est.blockedGroups).toHaveLength(0);
    // Baseline is the host-relative floor, not the flat tier constant.
    expect(est.osFloorGb).toBeCloseTo(resolveOsFloorGb(11.4), 5);
  });

  it('projects conservatively vs measured usage — weights are the gap', () => {
    // Ground truth from running this tier on an 11.4 GB Linux host:
    // /api/memory reported 6.9 GB used with both servers live.
    //
    // The projection is higher because llama.cpp mmaps the GGUF: the weights are
    // page-cache backed and reported as AVAILABLE, not used. Charging them is
    // the safe direction for an OOM budget (and correct on macOS, where MLX
    // wires them), but it means totalRamGb and used_gb are not the same quantity.
    // Pinned so the relationship stays understood rather than rediscovered.
    const est = project(tier12, HOST_12GB);
    const MEASURED_USED_GB = 6.9;
    expect(est.totalRamGb).toBeGreaterThan(MEASURED_USED_GB);
    expect(est.totalRamGb - est.modelWeightRamGb).toBeLessThan(MEASURED_USED_GB + 0.5);
  });

  it('still fits when /api/memory is down (fallback tier)', () => {
    const est = project(tier12, null);
    expect(est.budgetVerified).toBe(false);
    expect(est.band.id).not.toBe('high');
  });
});
