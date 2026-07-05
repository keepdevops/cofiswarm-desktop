/**
 * Observability endpoints for the Workspace dashboards:
 *  - RAG embedding progress (pgvector ingest jobs)
 *  - Circuit breakers + alerts (coordinator resilience)
 *
 * All three follow the house style: try/catch with an explicit console.error,
 * shape validation, and a safe empty fallback so a missing/unreachable route
 * degrades to the offline demo instead of throwing into the render tree.
 */
import { API_BASE } from './base';

/** GET /api/rag/embeddings → array of pgvector embedding jobs. */
export async function fetchEmbeddingProgress() {
  try {
    const res = await fetch(`${API_BASE}/rag/embeddings`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    const jobs = Array.isArray(data) ? data : data?.jobs;
    if (!Array.isArray(jobs)) throw new Error('expected array from /api/rag/embeddings');
    return jobs;
  } catch (e) {
    console.error('Embedding progress fetch failed:', e);
    return null; // null → caller falls back to demo data
  }
}

/** GET /api/circuit-breakers → { breakers: [...], alerts: [...] }. */
export async function fetchCircuitState() {
  try {
    const res = await fetch(`${API_BASE}/circuit-breakers`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (!data || typeof data !== 'object') throw new Error('expected object from /api/circuit-breakers');
    return {
      breakers: Array.isArray(data.breakers) ? data.breakers : [],
      alerts: Array.isArray(data.alerts) ? data.alerts : [],
    };
  } catch (e) {
    console.error('Circuit-breaker state fetch failed:', e);
    return null; // null → caller falls back to demo data
  }
}
