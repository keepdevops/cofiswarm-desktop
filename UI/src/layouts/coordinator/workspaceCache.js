// Pure cache helpers for the Workspace "Agents" tab: map agents to their
// KV/MLX/vLLM pressure readings, roll them up into a per-backend summary, and
// serialize a downloadable snapshot. Kept side-effect-free so it stays testable.

// The three cache families we always keep a visual up for, in display order.
export const CACHE_KINDS = [
  { backend: 'kv', label: 'KV CACHE' },
  { backend: 'mlx', label: 'MLX CACHE' },
  { backend: 'vllm', label: 'vLLM CACHE' },
];

// Normalize an agent's backend string to one of kv | mlx | vllm.
export function backendKind(backend) {
  const b = String(backend || 'llama').toLowerCase();
  if (b === 'mlx') return 'mlx';
  if (b === 'vllm') return 'vllm';
  return 'kv';
}

// Match an agent to its KV-pressure reading. Readings are per-port and carry a
// `names` list; some agents also carry `.port`. metricHistory.portForAgent
// uses this same match.
export function readingForAgent(agent, kvReadings) {
  return kvReadings.find((r) => (r.names || []).includes(agent.name))
    || (agent.port != null ? kvReadings.find((r) => r.port === agent.port) : null)
    || null;
}

export function cacheInfo(agent, kvReadings) {
  const reading = readingForAgent(agent, kvReadings);
  const kind = backendKind(agent.backend || agent.engine || reading?.backend);
  const label = CACHE_KINDS.find((k) => k.backend === kind)?.label || 'KV CACHE';
  const live = !!reading && Number.isFinite(reading.usage);
  const pct = live ? Math.round(reading.usage * 100) : 0;
  return { backend: kind, label, pct, live };
}

// Thresholds: accent-blue < 50, amber 50–69, red ≥ 70. The healthy/low band
// uses the Workspace accent (--cf-blue) — the same blue as the LIVE badge and
// the "Fits budget" state — so positive status is consistent across the
// coordinator, not green. Amber/red keep their warn/crit semantics.
export function barColor(pct) {
  if (pct >= 70) return 'var(--kv-crit)';
  if (pct >= 50) return 'var(--kv-warn)';
  return 'var(--cf-blue)';
}

/**
 * Roll the roster up into a per-backend summary — one entry per cache family
 * (always all three, so the visual stays put even when a family is idle).
 * @returns {Array<{ backend, label, count, avgPct, maxPct, live }>}
 */
// The embedder is MLX even when every agent is llama. Its reading is this
// process's allocator, not a queue, so it only fills the card when no MLX
// agent has a live number of its own.
function embedderReading(kvReadings) {
  return (kvReadings || []).find((r) => r
    && r.source === 'embedder'
    && r.backend === 'mlx'
    && r.ok !== false
    && Number.isFinite(r.usage)) || null;
}

// Bytes the card can show. Under a megabyte the weights are not resident.
export function formatMlxBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1e6) return '0 MB';
  if (bytes >= 1e9) {
    const gb = bytes / 1e9;
    return `${gb >= 10 ? Math.round(gb) : gb.toFixed(1)} GB`;
  }
  return `${Math.round(bytes / 1e6)} MB`;
}

export function summarizeCaches(roster, kvReadings) {
  const buckets = { kv: [], mlx: [], vllm: [] };
  roster.forEach((a) => {
    const info = cacheInfo(a, kvReadings);
    buckets[info.backend].push(info);
  });
  const embedder = embedderReading(kvReadings);
  return CACHE_KINDS.map(({ backend, label }) => {
    const items = buckets[backend];
    const live = items.filter((i) => i.live);
    const pcts = live.map((i) => i.pct);
    const avgPct = pcts.length ? Math.round(pcts.reduce((s, p) => s + p, 0) / pcts.length) : 0;
    const maxPct = pcts.length ? Math.max(...pcts) : 0;
    const row = {
      backend, label, count: items.length, avgPct, maxPct,
      live: live.length > 0, embedder: false,
      figure: live.length ? `${avgPct}%` : '—',
    };
    if (backend === 'mlx' && !row.live && embedder) {
      const pct = Math.round(Math.max(0, Math.min(1, embedder.usage)) * 100);
      const figure = formatMlxBytes(Number(embedder.active_bytes));
      return {
        ...row, avgPct: pct, maxPct: pct, live: true, embedder: true, figure,
      };
    }
    return row;
  });
}

/**
 * Build a JSON snapshot Blob of the current cache state (summary + per-agent
 * readings) plus a timestamped filename, for the "Save to file" action.
 * `now` is injected so callers control the timestamp (and tests stay stable).
 * @returns {{ blob: Blob, filename: string, snapshot: object }}
 */
export function buildCacheSnapshot(roster, kvReadings, now) {
  const iso = now.toISOString();
  const summary = summarizeCaches(roster, kvReadings).map((s) => ({
    cache: s.label, agents: s.count, avg_pct: s.avgPct, max_pct: s.maxPct, live: s.live,
  }));
  const agents = roster.map((a) => {
    const info = cacheInfo(a, kvReadings);
    return {
      name: a.name,
      model: a.model || a.engine || null,
      port: a.port ?? null,
      cache: info.label,
      usage_pct: info.live ? info.pct : null,
      live: info.live,
    };
  });
  const snapshot = { captured_at: iso, summary, agents };
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const stamp = iso.slice(0, 19).replace(/:/g, '-');
  return { blob, filename: `cache-snapshot-${stamp}.json`, snapshot };
}
