import { API_BASE, coalesce, modelsCacheValue, modelsCacheAt, setModelsCache, invalidateModelsCache } from './base';

const MODELS_CACHE_TTL_MS = 20000;

export { invalidateModelsCache };
export { fetchHostMemory, fetchKvPressure, clearKvCache, checkHealth, setCacheConfig, checkRagHealth } from './configApi.health';

/**
 * Fetch available model files from the models directory.
 * The proxy's scan of the model directory is the only source when it answers,
 * including an empty list: that scan is the catalogue. The /models.json static
 * list used to be merged in on every call, so models that were not on disk
 * showed up in the picker. The static list is now used only when the proxy is
 * unreachable or errors, and that is logged.
 */
export async function fetchModels() {
  const now = Date.now();
  if (modelsCacheValue != null && (now - modelsCacheAt) < MODELS_CACHE_TTL_MS) {
    return modelsCacheValue;
  }

  return coalesce('models', async () => {
    try {
      const response = await fetch(`${API_BASE}/models`);
      if (response.ok) {
        const liveModels = await response.json();
        setModelsCache(liveModels);
        return liveModels;
      }
      console.error(`[configApi] GET ${API_BASE}/models failed: HTTP ${response.status}`);
    } catch (e) {
      console.error(`[configApi] GET ${API_BASE}/models failed — is the proxy running?`, e);
    }

    // Proxy unavailable or the scan failed: show the bundled list so the UI is
    // not empty. A successful scan, including [], already returned above and
    // is the catalogue. These entries are not verified against the disk.
    const staticRes = await fetch('/models.json');
    const staticModels = staticRes.ok ? await staticRes.json() : [];
    if (!staticModels.length) {
      throw new Error('Failed to fetch models (proxy and static fallback both unavailable)');
    }
    console.warn(`[configApi] proxy unavailable — showing ${staticModels.length} models from /models.json (not verified on disk)`);
    setModelsCache(staticModels);
    return staticModels;
  });
}

/**
 * Fetch base swarm role definitions from swarm-config.json.
 * Falls back to /swarm-config.json (public static) when the proxy is unreachable.
 */
export async function fetchSwarmConfig() {
  return coalesce('swarm-config', async () => {
    try {
      const response = await fetch(`${API_BASE}/swarm-config`);
      if (response.ok) return response.json();
    } catch {
      // proxy not running — fall through to static fallback
    }
    const fallback = await fetch('/swarm-config.json');
    if (!fallback.ok) throw new Error('Failed to fetch swarm config (proxy and static fallback both unavailable)');
    return fallback.json();
  });
}

export { startConversion, pollConversion } from './vllmApi';
