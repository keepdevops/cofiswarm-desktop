import { send } from './httpClient';
import { isObject, isPressureList } from './apiTypes';

export async function fetchHostMemory() {
  try {
    const res = await send(`/memory`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!isObject(data)) throw new Error('expected object from /api/memory');
    return data;
  } catch (e) {
    console.error('Host memory fetch failed:', e);
    return { ok: false, source: 'host' };
  }
}

// Per-agent health from the coordinator (GET /api/health/agents), keyed by
// agent name. The __config metadata key is dropped so it never renders as an
// agent. Returns null on failure (logged) so the poller keeps the last reading.
export async function fetchAgentHealth() {
  try {
    const res = await send(`/health/agents`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!isObject(data)) throw new Error('expected object from /api/health/agents');
    const { __config, ...byAgent } = data;
    return byAgent;
  } catch (e) {
    console.error('[configApi] agent health fetch failed:', e);
    return null;
  }
}

/** @returns {Promise<import('./apiTypes').PressureEntry[]>} [] on failure (logged) */
export async function fetchKvPressure() {
  try {
    const res = await send(`/pressure`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!isPressureList(data)) throw new Error('expected array from /api/pressure');
    return data;
  } catch (e) {
    console.error('KV pressure fetch failed:', e);
    return [];
  }
}

// The orchestrate sidecar's MLX queue readings (Python modes), same entry shape
// as /api/pressure. The proxy answers [] when the sidecar is down.
export async function fetchOrchestratePressure() {
  try {
    const res = await send(`/orchestrate/pressure`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!isPressureList(data)) throw new Error('expected array from /api/orchestrate/pressure');
    return data;
  } catch (e) {
    console.error('Orchestrate pressure fetch failed:', e);
    return [];
  }
}

// Per-server, per-slot KV with the agent that last used each slot (GET /api/kv/slots).
// Throws so the panel can show the failure instead of an empty table.
export async function fetchKvSlots() {
  const res = await send(`/kv/slots`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`/api/kv/slots returned ${res.status}`);
  const data = await res.json();
  if (!isPressureList(data)) throw new Error('expected array from /api/kv/slots');
  return data;
}

export async function clearKvCache() {
  try {
    const response = await send(`/clear-cache`, { method: 'POST' });
    if (!response.ok) throw new Error(`Clear cache failed: ${response.status}`);
    return response.json();
  } catch (e) {
    console.error('[configApi] clearKvCache failed:', e);
    throw e;
  }
}

// A proxy that accepts the connection but never answers would otherwise leave
// the first status check — and every screen gated on it — pending forever.
// 5 s, not 3: a new tab's first connection can queue briefly behind other tabs'
// keep-alives on the proxy, and a queued health check is not an offline stack.
export const HEALTH_TIMEOUT_MS = 5000;

/** @returns {Promise<boolean>} false when the proxy is down or slow (logged) */
export async function checkHealth() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await send(`/health`, { signal: controller.signal });
    return response.ok;
  } catch (e) {
    const reason = e?.name === 'AbortError' ? `no answer within ${HEALTH_TIMEOUT_MS} ms` : e;
    console.error('[configApi] health check failed:', reason);
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}
