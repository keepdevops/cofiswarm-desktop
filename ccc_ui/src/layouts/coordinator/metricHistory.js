// Pure ring-buffer helpers for the Workspace "Agents" running-history charts.
// The Agents tab already polls GET /api/pressure every 250ms (useKvPoller) and
// throws every prior reading away. Here we accumulate those readings — coalesced
// to a 1s cadence and capped — into a per-engine (per-port) time series so the
// expandable charts can plot cache usage % and tokens/sec over time. Kept
// side-effect-free (mirrors workspaceCache.js) so it stays testable.

import { backendKind } from './workspaceCache';

// ~2 minutes of history at a 1s cadence = ~120 points per series. Both are the
// single knobs for window length / memory footprint.
export const SAMPLE_MS = 1000;
export const HISTORY_CAP = 120;

// Match an agent to the port of its KV-pressure reading — the SAME logic
// cacheInfo() uses (readings are per-port and carry a `names` list; some agents
// also carry `.port`). Returns the port number, or null if it can't be matched.
export function portForAgent(agent, kvReadings = []) {
  const reading = kvReadings.find((r) => (r.names || []).includes(agent.name))
    || (agent.port != null ? kvReadings.find((r) => r.port === agent.port) : null)
    || null;
  return reading ? reading.port : (agent.port ?? null);
}

// Derive an instantaneous throughput (tokens/sec-ish) for one reading, given the
// previous raw reading and the elapsed seconds. Backend-specific:
//   llama — diff the cumulative tokens_predicted_total counter over dt
//   mlx   — decode_rate_tps is already a rate, pass it through
//   vllm  — no token counter exposed; surface concurrent running requests
// Returns a finite number ≥ 0, or null when the input is unusable (so callers
// can skip the point rather than plot a bogus value).
export function throughputOf(reading, prevReading, dtSecs) {
  const kind = backendKind(reading.backend);
  if (kind === 'mlx') {
    if (reading.decode_rate_tps == null) return null;
    const tps = Number(reading.decode_rate_tps);
    return Number.isFinite(tps) ? Math.max(0, tps) : null;
  }
  if (kind === 'vllm') {
    if (reading.slots_busy == null) return null;
    const running = Number(reading.slots_busy);
    return Number.isFinite(running) ? Math.max(0, running) : null;
  }
  // llama (default): counter diff. Needs a valid previous sample and dt.
  const cur = Number(reading.tokens_predicted_total);
  const prev = prevReading != null ? Number(prevReading.tokens_predicted_total) : NaN;
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || !(dtSecs > 0)) return null;
  const delta = cur - prev;
  if (!(delta >= 0)) return null; // counter reset (server restart) — drop this point
  return delta / dtSecs;
}

// Cache usage as a whole-number percent (0..100), or null if unavailable.
export function usagePct(reading) {
  if (reading.usage == null) return null; // distinguish "unknown" from a real 0%
  const u = Number(reading.usage);
  if (!Number.isFinite(u)) return null;
  return Math.max(0, Math.min(100, Math.round(u * 100)));
}

/**
 * Append the latest kvReadings to the per-port history buffer, coalesced to a
 * ~1s cadence and capped at `capacity` points per port. Pure: returns a NEW
 * Map and never mutates the input. `now` (ms epoch) is injected so callers
 * control the clock (and tests stay deterministic).
 *
 * Buffer shape: Map<port, {
 *   samples: Array<{ t, usage, tps }>,  // usage/tps may be null when unreadable
 *   lastAt: number,                     // ms of the last accepted sample
 *   lastRaw: object,                    // last raw reading (for counter diffs)
 * }>
 */
export function appendSample(buffer, kvReadings, now, capacity = HISTORY_CAP) {
  const next = new Map(buffer);
  const seenPorts = new Set();

  (kvReadings || []).forEach((reading) => {
    if (!reading || reading.port == null) return;
    const port = reading.port;
    seenPorts.add(port);
    const prev = next.get(port) || { samples: [], lastAt: 0, lastRaw: null };

    // Coalesce: only accept one sample per SAMPLE_MS window. Keep the last
    // ACCEPTED reading as the diff baseline (do NOT refresh lastRaw here):
    // refreshing it every ~250ms poll shrinks the baseline to the final
    // sub-window, so the tps divides a ~250ms token delta by the ~1s dt — and
    // reads 0 whenever that last sub-window generated nothing, which looks like
    // "tok/s isn't updating" on a bursty llama-server. Holding the baseline lets
    // the next accepted sample average tok/s over the full ~1s window.
    if (now - prev.lastAt < SAMPLE_MS) return;

    const dtSecs = prev.lastAt ? (now - prev.lastAt) / 1000 : 0;
    const sample = {
      t: now,
      usage: usagePct(reading),
      tps: throughputOf(reading, prev.lastRaw, dtSecs),
    };
    const samples = [...prev.samples, sample];
    if (samples.length > capacity) samples.splice(0, samples.length - capacity);
    next.set(port, { samples, lastAt: now, lastRaw: reading });
  });

  return next;
}

// Selector: the sample array for a given port (empty array if none yet).
export function historyForPort(buffer, port) {
  if (port == null) return [];
  const entry = buffer.get(port);
  return entry ? entry.samples : [];
}

// Selector: the sample array for an agent, resolved via its port.
export function historyForAgent(buffer, agent, kvReadings = []) {
  return historyForPort(buffer, portForAgent(agent, kvReadings));
}

/**
 * Merge the histories of several ports (all engines of one backend family) into
 * one series for a per-engine card: average usage %, sum throughput, per index.
 * Ports sampled on the same 250ms poll share a `now`, so the series stay
 * index-aligned; we zip from the tail (most recent) so a late-joining port
 * doesn't skew older points. Returns [] when no port has history yet.
 */
export function mergePortHistories(buffer, ports = []) {
  const series = ports.map((p) => historyForPort(buffer, p)).filter((s) => s.length);
  if (series.length === 0) return [];
  const len = Math.min(...series.map((s) => s.length));
  const out = [];
  for (let i = 0; i < len; i += 1) {
    const row = series.map((s) => s[s.length - len + i]);
    const usages = row.map((r) => r.usage).filter((u) => u != null);
    const tpses = row.map((r) => r.tps).filter((v) => v != null);
    out.push({
      t: row[0].t,
      usage: usages.length ? Math.round(usages.reduce((a, b) => a + b, 0) / usages.length) : null,
      tps: tpses.length ? tpses.reduce((a, b) => a + b, 0) : null,
    });
  }
  return out;
}

// Short throughput-axis label for a backend family (kv/mlx expose token rates;
// vllm exposes concurrent running requests, not tokens).
export function throughputLabel(backend) {
  return backendKind(backend) === 'vllm' ? 'running' : 'tok/s';
}

// Ports (from the current readings) belonging to one backend family — used to
// merge per-engine-card history.
export function portsForBackend(kvReadings = [], kind) {
  return kvReadings
    .filter((r) => backendKind(r.backend) === kind && r.port != null)
    .map((r) => r.port);
}
