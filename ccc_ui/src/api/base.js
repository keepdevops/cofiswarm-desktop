/**
 * Shared API infrastructure: base URLs, request coalescing, models cache,
 * and response normalization helpers used by all swarm API modules.
 */

function normalizeApiBase() {
  const raw = process.env.REACT_APP_API_BASE;
  if (raw === undefined || raw === '') {
    return 'http://localhost:3002/api';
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
    return 'http://localhost:3002/api/mlx';
  }
  return '/api/mlx';
}

export const MLX_API_BASE = normalizeMlxApiBase();

/**
 * Base URL for the RAG ingest sidecar (orchestration/rag/service.py).
 * Default: http://127.0.0.1:8001 — set REACT_APP_RAG_INGEST_BASE to override.
 * NB: use the literal IPv4 loopback, not "localhost". The sidecar binds
 * 127.0.0.1 (IPv4) only, but macOS resolves "localhost" to ::1 (IPv6) first,
 * so a "localhost" fetch is refused and the document list comes back empty.
 */
export const RAG_INGEST_BASE = (process.env.REACT_APP_RAG_INGEST_BASE
  || 'http://127.0.0.1:8001').replace(/\/+$/, '');

/**
 * Base URL for the session file workspace sidecar (orchestration/files/service.py).
 * Default: http://127.0.0.1:8002 — set REACT_APP_FILES_BASE to override.
 * NB: use the literal IPv4 loopback, not "localhost" — the sidecar binds
 * 127.0.0.1 (IPv4) only, but macOS resolves "localhost" to ::1 (IPv6) first,
 * so a "localhost" fetch is refused.
 */
export const FILES_BASE = (process.env.REACT_APP_FILES_BASE
  || 'http://127.0.0.1:8002').replace(/\/+$/, '');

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
