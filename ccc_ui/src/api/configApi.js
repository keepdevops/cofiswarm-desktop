import { API_BASE, coalesce, modelsCacheValue, modelsCacheAt, setModelsCache, invalidateModelsCache } from './base';

const MODELS_CACHE_TTL_MS = 20000;

export { invalidateModelsCache };
export { fetchHostMemory, fetchKvPressure, clearKvCache, checkHealth } from './configApi.health';

/**
 * Fetch the model files on disk: the proxy's scan of the model directory.
 * That scan is the only source, including an empty list. There is no static
 * fallback: the bundled /models.json listed paths nothing had verified, so an
 * offline picker offered models that could not launch. What can be DOWNLOADED
 * is ccc_config/model-catalog.json, used by the download scripts, not the UI.
 * Throws when the proxy cannot answer; callers decide what an empty picker means.
 */
export async function fetchModels() {
  const now = Date.now();
  if (modelsCacheValue != null && (now - modelsCacheAt) < MODELS_CACHE_TTL_MS) {
    return modelsCacheValue;
  }

  return coalesce('models', async () => {
    let response;
    try {
      response = await fetch(`${API_BASE}/models`);
    } catch (e) {
      console.error(`[configApi] GET ${API_BASE}/models failed — is the proxy running?`, e);
      throw new Error('Failed to fetch models: proxy unreachable');
    }
    if (!response.ok) {
      console.error(`[configApi] GET ${API_BASE}/models failed: HTTP ${response.status}`);
      throw new Error(`Failed to fetch models: HTTP ${response.status}`);
    }
    const liveModels = await response.json();
    if (!Array.isArray(liveModels)) {
      console.error('[configApi] GET /models returned a non-array:', liveModels);
      throw new Error('Failed to fetch models: response is not a list');
    }
    setModelsCache(liveModels);
    return liveModels;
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
