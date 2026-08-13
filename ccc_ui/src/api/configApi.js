import { API_BASE, coalesce, modelsCacheValue, modelsCacheAt, setModelsCache, invalidateModelsCache } from './base';

const MODELS_CACHE_TTL_MS = 20000;

export { invalidateModelsCache };
export { fetchHostMemory, fetchKvPressure, clearKvCache, checkHealth, setCacheConfig, checkRagHealth } from './configApi.health';

/**
 * Fetch available model files from the models directory.
 *
 * The live proxy scan is AUTHORITATIVE whenever it answers with anything: it is
 * disk truth, and /models.json is a fallback, not a supplement. This used to be
 * a union, which meant a model deleted from disk could never leave the catalogue
 * — and that catalogue is where planModelDowngrades (coordinatorAutotuneModels)
 * picks its swap targets, so auto-tune would happily propose moving an agent to
 * a .gguf that no longer exists, which then fails as `unresolved` in
 * buildDeployRoster at launch.
 *
 * A live response of [] is ambiguous — an empty models dir, or a misconfigured
 * MATRIX_MODELS_DIR — so that one case still falls back to the static list, but
 * loudly. Falls back entirely to /models.json when the proxy is unreachable.
 */
export async function fetchModels() {
  const now = Date.now();
  if (modelsCacheValue != null && (now - modelsCacheAt) < MODELS_CACHE_TTL_MS) {
    return modelsCacheValue;
  }

  return coalesce('models', async () => {
    let liveModels = null;
    try {
      const response = await fetch(`${API_BASE}/models`);
      if (response.ok) liveModels = await response.json();
    } catch {
      // proxy not running — fall through to static fallback
    }

    // The scanner answered with real entries — that IS the catalogue. Anything
    // in /models.json but not here has been removed from disk, and must not be
    // resurrected.
    if (liveModels && liveModels.length > 0) {
      setModelsCache(liveModels);
      return liveModels;
    }

    const staticRes = await fetch('/models.json');
    const staticModels = staticRes.ok ? await staticRes.json() : [];

    if (liveModels) {
      console.warn('[fetchModels] proxy scan returned 0 models — falling back to '
        + '/models.json; check MATRIX_MODELS_DIR if models are installed');
    }

    if (!staticModels.length) {
      throw new Error('Failed to fetch models (proxy and static fallback both unavailable)');
    }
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
