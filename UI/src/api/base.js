/**
 * Shared API infrastructure: base URLs, request coalescing, models cache,
 * and response normalization helpers used by all swarm API modules.
 */
import { devProxyUrl } from './stackPorts';

function normalizeApiBase() {
  const raw = import.meta.env.VITE_API_BASE;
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

