import {
  appendSample, throughputOf, usagePct, historyForAgent, historyForPort,
  mergePortHistories, throughputLabel, portsForBackend, portForAgent,
  SAMPLE_MS, HISTORY_CAP,
} from './metricHistory';

const t0 = 1_000_000; // fixed epoch base (ms); tests inject the clock

test('usagePct clamps and rounds; null when unreadable', () => {
  expect(usagePct({ usage: 0.8 })).toBe(80);
  expect(usagePct({ usage: 0.126 })).toBe(13);
  expect(usagePct({ usage: 1.5 })).toBe(100);
  expect(usagePct({ usage: null })).toBeNull();
  expect(usagePct({})).toBeNull();
});

test('throughputOf: llama diffs the token counter over dt', () => {
  const cur = { backend: 'llama', tokens_predicted_total: 200 };
  const prev = { tokens_predicted_total: 100 };
  expect(throughputOf(cur, prev, 2)).toBe(50); // (200-100)/2s
  // counter reset (server restart) → drop the point
  expect(throughputOf({ backend: 'llama', tokens_predicted_total: 5 }, { tokens_predicted_total: 100 }, 2)).toBeNull();
  // no previous baseline → null
  expect(throughputOf(cur, null, 2)).toBeNull();
});

test('throughputOf: mlx passthrough, vllm running requests', () => {
  expect(throughputOf({ backend: 'mlx', decode_rate_tps: 42.3 }, null, 1)).toBeCloseTo(42.3);
  expect(throughputOf({ backend: 'vllm', slots_busy: 3 }, null, 1)).toBe(3);
  expect(throughputOf({ backend: 'vllm' }, null, 1)).toBeNull();
});

test('appendSample coalesces to a 1s cadence and derives usage/tps', () => {
  const readings = (tp) => [{ port: 8001, names: ['A'], backend: 'llama', usage: 0.5, tokens_predicted_total: tp }];
  let buf = new Map();
  buf = appendSample(buf, readings(100), t0);            // first sample (tps null — no baseline)
  buf = appendSample(buf, readings(150), t0 + 250);      // within 1s window → coalesced out (baseline held at 100)
  buf = appendSample(buf, readings(400), t0 + SAMPLE_MS); // accepted 1s later
  const s = historyForPort(buf, 8001);
  expect(s).toHaveLength(2);
  expect(s[0]).toMatchObject({ usage: 50, tps: null });
  // dt = 1s; baseline stays at the last accepted sample (100), so 100→400 = 300 tok/s
  expect(s[1].usage).toBe(50);
  expect(s[1].tps).toBe(300);
});

test('appendSample caps each series at capacity (ring buffer)', () => {
  let buf = new Map();
  for (let i = 0; i <= HISTORY_CAP + 10; i += 1) {
    buf = appendSample(buf, [{ port: 9000, backend: 'mlx', usage: 0.1, decode_rate_tps: i }], t0 + i * SAMPLE_MS);
  }
  expect(historyForPort(buf, 9000)).toHaveLength(HISTORY_CAP);
});

test('appendSample is pure (does not mutate the input buffer)', () => {
  const buf = new Map();
  const next = appendSample(buf, [{ port: 1, backend: 'mlx', usage: 0.2, decode_rate_tps: 1 }], t0);
  expect(buf.size).toBe(0);
  expect(next.size).toBe(1);
});

test('portForAgent + historyForAgent resolve via names then port', () => {
  const kvReadings = [{ port: 8001, names: ['Lead'], backend: 'llama' }];
  let buf = new Map();
  buf = appendSample(buf, [{ port: 8001, names: ['Lead'], backend: 'llama', usage: 0.3, tokens_predicted_total: 0 }], t0);
  buf = appendSample(buf, [{ port: 8001, names: ['Lead'], backend: 'llama', usage: 0.4, tokens_predicted_total: 10 }], t0 + SAMPLE_MS);
  expect(portForAgent({ name: 'Lead' }, kvReadings)).toBe(8001);
  expect(portForAgent({ name: 'X', port: 8001 }, [])).toBe(8001);
  expect(historyForAgent(buf, { name: 'Lead' }, kvReadings)).toHaveLength(2);
});

test('mergePortHistories averages usage and sums tps across ports, tail-aligned', () => {
  let buf = new Map();
  // port A has 2 samples, port B joined late with 1 — merge on the shared tail
  buf = appendSample(buf, [{ port: 1, backend: 'mlx', usage: 0.2, decode_rate_tps: 10 }], t0);
  buf = appendSample(buf, [
    { port: 1, backend: 'mlx', usage: 0.6, decode_rate_tps: 30 },
    { port: 2, backend: 'mlx', usage: 0.4, decode_rate_tps: 20 },
  ], t0 + SAMPLE_MS);
  const merged = mergePortHistories(buf, [1, 2]);
  expect(merged).toHaveLength(1); // min length across ports
  expect(merged[0].usage).toBe(50); // avg(60,40)
  expect(merged[0].tps).toBe(50);   // sum(30,20)
});

test('throughputLabel + portsForBackend classify by family', () => {
  expect(throughputLabel('vllm')).toBe('running');
  expect(throughputLabel('llama')).toBe('tok/s');
  expect(throughputLabel('mlx')).toBe('tok/s');
  const readings = [
    { port: 1, backend: 'llama' }, { port: 2, backend: 'mlx' }, { port: 3, backend: 'vllm' },
  ];
  expect(portsForBackend(readings, 'kv')).toEqual([1]);
  expect(portsForBackend(readings, 'mlx')).toEqual([2]);
  expect(portsForBackend(readings, 'vllm')).toEqual([3]);
});
