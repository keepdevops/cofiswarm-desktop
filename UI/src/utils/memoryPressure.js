// Live readings only. The memory band is the proxy's plan budget; this file
// never estimates weights, KV, or a host size.

const KV_USAGE_WARN = 0.85;

/** Highest live llama/vLLM KV fill. MLX has no KV reading, so it is skipped. */
export function maxKvUsage(kvReadings) {
  const live = (kvReadings || []).filter(
    r => r?.ok && r.backend !== 'mlx' && Number.isFinite(r.usage),
  );
  if (!live.length) return null;
  return Math.max(...live.map(r => r.usage));
}

/**
 * One sentence to show before a prompt, or null when there is nothing to say.
 * The band and the GB figures are the proxy's `budget`. The KV percent is the
 * live slot reading. No local ratio, mode weight, or fallback machine size.
 */
export function submitMemoryNote({ budget, kvReadings } = {}) {
  const known = budget && budget.host_known === true;
  if (known && (budget.band === 'high' || budget.band === 'medium')) {
    const projected = Number(budget.projected_gb);
    const limit = Number(budget.budget_gb);
    if (Number.isFinite(projected) && Number.isFinite(limit)) {
      const band = budget.band === 'high' ? 'HIGH' : 'MEDIUM';
      return `Memory ${band}: ~${projected.toFixed(1)} GB projected of ${limit.toFixed(0)} GB`;
    }
    console.error('submitMemoryNote: budget band has no projected_gb/budget_gb', budget);
  }
  const kvMax = maxKvUsage(kvReadings);
  if (kvMax != null && kvMax >= KV_USAGE_WARN) {
    return `KV cache slots ${Math.round(kvMax * 100)}% full`;
  }
  return null;
}
