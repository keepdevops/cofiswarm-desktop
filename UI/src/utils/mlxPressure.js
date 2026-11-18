// MLX CACHE bar inputs. An MLX engine has no KV cache to read, so its "usage"
// is a queue reading (pending / (pending + 4)) kept by whoever sends it work:
// the C++ coordinator (GET /api/pressure) for its modes, the Python sidecar
// (GET /api/orchestrate/pressure) for debate, map_reduce and the other Python
// modes. Merge the two, then hold each peak so a short turn stays visible.

export const MLX_DECAY_MS = 15000;

const isMlx = (r) => r && r.backend === 'mlx';
const usageOf = (r) => (Number.isFinite(r?.usage) ? r.usage : -Infinity);

/**
 * The proxy's readings with the sidecar's MLX readings folded in: per MLX
 * port the busier reading wins, so neither path's activity hides the other's.
 * Sidecar ports the proxy does not report are appended; non-MLX sidecar
 * entries are ignored (llama and vLLM report their own cache use).
 */
export function mergePressure(primary, secondary) {
  const base = Array.isArray(primary) ? primary : [];
  const extra = new Map();
  (Array.isArray(secondary) ? secondary : []).forEach((r) => {
    if (isMlx(r) && r.port != null) extra.set(r.port, r);
  });
  const out = base.map((r) => {
    if (!isMlx(r) || !extra.has(r.port)) return r;
    const other = extra.get(r.port);
    extra.delete(r.port);
    return usageOf(other) > usageOf(r) ? other : r;
  });
  return [...out, ...extra.values()];
}

/**
 * Hold each MLX port's peak usage and fade it linearly to the live reading
 * over decayMs. `state` is a Map the caller keeps between polls (port ->
 * {peak, at}); nowMs is the caller's clock. Returns new reading objects for
 * MLX ports and the input objects for everything else.
 */
export function applyMlxDecay(readings, state, nowMs, decayMs = MLX_DECAY_MS) {
  const seen = new Set();
  const out = (readings || []).map((r) => {
    if (!isMlx(r) || !Number.isFinite(r.usage)) return r;
    seen.add(r.port);
    const s = state.get(r.port);
    const held = s ? s.peak * Math.max(0, 1 - (nowMs - s.at) / decayMs) : 0;
    if (r.usage >= held) {
      state.set(r.port, { peak: r.usage, at: nowMs });
      return { ...r };
    }
    return { ...r, usage: held };
  });
  [...state.keys()].forEach((port) => { if (!seen.has(port)) state.delete(port); });
  return out;
}
