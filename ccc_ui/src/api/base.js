/**
 * Shared API infrastructure: base URLs, request coalescing, models cache,
 * and response normalization helpers used by all swarm API modules.
 */
import { devProxyUrl } from './stackPorts';

function normalizeApiBase() {
  const raw = process.env.REACT_APP_API_BASE;
  if (raw === undefined || raw === '') {
    return devProxyUrl('/api');
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
  }
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
}

export const API_BASE = normalizeApiBase();

/**
 * Base URL for the native C++ MLX coordinator routes on :3002.
 * MS-143: dev default moved from :3003 (Python) to :3002 (C++ coordinator).
 * Production: same-origin /api/mlx via nginx → :3002. Override with REACT_APP_MLX_API_BASE.
 */
function normalizeMlxApiBase() {
  const raw = process.env.REACT_APP_MLX_API_BASE;
  if (raw !== undefined && raw !== '') {
    return raw.trim().replace(/\/+$/, '');
  }
  if (process.env.NODE_ENV === 'development') {
    return devProxyUrl('/api/mlx');
  }
  return '/api/mlx';
}

export const MLX_API_BASE = normalizeMlxApiBase();

/** Concurrent callers await one in-flight request (App + CONFIGURE + panels). */
const inflight = new Map();
export function coalesce(key, fn) {
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = (async () => {
    try {
      return await fn();
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

export let modelsCacheValue = null;
export let modelsCacheAt = 0;

export function invalidateModelsCache() {
  modelsCacheValue = null;
  modelsCacheAt = 0;
}

export function setModelsCache(value) {
  modelsCacheValue = value;
  modelsCacheAt = Date.now();
}

/**
 * Normalize a coordinator /api/architect response into { mode, agents, final, meta }.
 * Accepts both the envelope shape (new) and the legacy flat-map shape.
 */
export function normalizeArchitectResponse(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)
      && raw.agents && typeof raw.agents === 'object') {
    return {
      mode: raw.mode || null,
      agents: raw.agents,
      final: raw.final ?? null,
      meta: raw.meta || {},
    };
  }
  return { mode: null, agents: raw || {}, final: null, meta: {} };
}
