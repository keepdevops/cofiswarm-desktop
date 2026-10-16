// Pin the KV rate table against measured llama-server usage. The Workspace
// auto-tune table sizes the live roster from GET /api/memory; there is no
// 12/16/32 GB config file to project.
import { computeRiskEstimate } from './SwarmConfig.risk';
import { kvGbPer1kTokens, serverOverheadGb } from './SwarmConfig.risk.helpers';

// A 12 GB host at rest, as /api/memory reports it (11.4 GiB usable of "12 GB").
const HOST_12GB = { ok: true, total_gb: 11.4, used_gb: 2.1, free_gb: 9.3 };

const MODELS = [
  { path: '/opt/cofiswarm-desktop/models/small/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
    name: 'Llama-3.2-3B', backend: 'llama', size_bytes: 2019377696 },
  { path: '/opt/cofiswarm-desktop/models/small/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    name: 'Llama-3.2-1B', backend: 'llama', size_bytes: 807694464 },
];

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
