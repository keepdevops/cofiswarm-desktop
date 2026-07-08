import { summarizeCaches, buildCacheSnapshot, backendKind } from './workspaceCache';

const roster = [
  { name: 'Lead', model: 'qwen', port: 8001, backend: 'llama' },
  { name: 'Mlx1', model: 'gemma', port: 8010, backend: 'mlx' },
];
const kvReadings = [
  { port: 8001, names: ['Lead'], usage: 0.8, ok: true, backend: 'llama' },
  { port: 8010, names: ['Mlx1'], usage: 0.2, ok: true, backend: 'mlx' },
];

test('backendKind normalizes engines to kv/mlx/vllm', () => {
  expect(backendKind('llama')).toBe('kv');
  expect(backendKind('MLX')).toBe('mlx');
  expect(backendKind('vllm')).toBe('vllm');
  expect(backendKind(undefined)).toBe('kv');
});

test('summarizeCaches always returns all three families with live rollups', () => {
  const s = summarizeCaches(roster, kvReadings);
  expect(s.map((x) => x.backend)).toEqual(['kv', 'mlx', 'vllm']);
  const kv = s.find((x) => x.backend === 'kv');
  expect(kv).toMatchObject({ count: 1, avgPct: 80, maxPct: 80, live: true });
  const vllm = s.find((x) => x.backend === 'vllm');
  expect(vllm).toMatchObject({ count: 0, avgPct: 0, live: false });
});

test('buildCacheSnapshot serializes a timestamped JSON blob', () => {
  const now = new Date('2026-07-08T12:34:56.000Z');
  const { filename, snapshot } = buildCacheSnapshot(roster, kvReadings, now);
  expect(filename).toBe('cache-snapshot-2026-07-08T12-34-56.json');
  expect(snapshot.captured_at).toBe('2026-07-08T12:34:56.000Z');
  expect(snapshot.agents).toHaveLength(2);
  expect(snapshot.agents[0]).toMatchObject({ name: 'Lead', cache: 'KV CACHE', usage_pct: 80, live: true });
  expect(snapshot.summary.find((c) => c.cache === 'MLX CACHE')).toMatchObject({ agents: 1 });
});
