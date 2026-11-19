import { API_BASE, coalesce, modelsCacheValue, modelsCacheAt, setModelsCache, invalidateModelsCache } from './base';
import { send } from './httpClient';
import { isSwarmConfig } from './apiTypes';

const MODELS_CACHE_TTL_MS = 20000;

export { invalidateModelsCache };
export {
  fetchHostMemory, fetchAgentHealth, fetchKvPressure, fetchOrchestratePressure, fetchKvSlots, clearKvCache, checkHealth,
} from './configApi.health';

/**
 * Fetch the model files on disk: the proxy's scan of the model directory.
 * That scan is the only source, including an empty list. There is no static
 * fallback: the bundled /models.json listed paths nothing had verified, so an
 * offline picker offered models that could not launch. What can be DOWNLOADED
 * is DATA/config/model-catalog.json, used by the download scripts, not the UI.
 * Throws when the proxy cannot answer; callers decide what an empty picker means.
 */
/** @returns {Promise<Array<Object>>} model files on disk */
export async function fetchModels() {
  const now = Date.now();
  if (modelsCacheValue != null && (now - modelsCacheAt) < MODELS_CACHE_TTL_MS) {
    return modelsCacheValue;
  }

  return coalesce('models', async () => {
    let response;
    try {
      response = await send(`/models`);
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
 * Fetch the roster the proxy is running (GET /api/swarm-config). There is no
 * static fallback: the old /swarm-config.json copy in public/ was a snapshot
 * of some earlier build, so an offline UI showed a roster nothing was running.
 * An unreachable proxy rejects with code 'PROXY_UNREACHABLE' so callers can
 * tell "stack is down" from a proxy that answered with an error.
 */
/** @returns {Promise<import('./apiTypes').SwarmConfig>} */
export async function fetchSwarmConfig() {
  return coalesce('swarm-config', async () => {
    let response;
    try {
      response = await send(`/swarm-config`);
    } catch (e) {
      console.error(`[configApi] GET ${API_BASE}/swarm-config failed — is the proxy running?`, e);
      const err = new Error('Failed to fetch swarm config: proxy unreachable');
      err.code = 'PROXY_UNREACHABLE';
      throw err;
    }
    if (!response.ok) {
      console.error(`[configApi] GET ${API_BASE}/swarm-config failed: HTTP ${response.status}`);
      throw new Error(`Failed to fetch swarm config: HTTP ${response.status}`);
    }
    const data = await response.json();
    if (!isSwarmConfig(data)) {
      console.error(`[configApi] GET ${API_BASE}/swarm-config: expected a config with an agents array`, data);
      throw new Error('Failed to fetch swarm config: expected a config with an agents array');
    }
    return data;
  });
}

