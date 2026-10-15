import { API_BASE } from './base';

export async function fetchHostMemory() {
  try {
    const res = await fetch(`${API_BASE}/memory`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!data || typeof data !== 'object') throw new Error('expected object from /api/memory');
    return data;
  } catch (e) {
    console.error('Host memory fetch failed:', e);
    return { ok: false, source: 'host' };
  }
}

export async function fetchKvPressure() {
  try {
    const res = await fetch(`${API_BASE}/pressure`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('expected array from /api/pressure');
    return data;
  } catch (e) {
    console.error('KV pressure fetch failed:', e);
    return [];
  }
}

export async function clearKvCache() {
  try {
    const response = await fetch(`${API_BASE}/clear-cache`, { method: 'POST' });
    if (!response.ok) throw new Error(`Clear cache failed: ${response.status}`);
    return response.json();
  } catch (e) {
    console.error('[configApi] clearKvCache failed:', e);
    throw e;
  }
}

export async function checkHealth() {
  try {
    const response = await fetch(`${API_BASE}/health`);
    return response.ok;
  } catch {
    return false;
  }
}
