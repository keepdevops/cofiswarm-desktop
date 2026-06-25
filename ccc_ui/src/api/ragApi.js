import { RAG_INGEST_BASE } from './base';

export async function ragIngestUpload(file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(`${RAG_INGEST_BASE}/ingest`, { method: 'POST', body: fd });
  if (!res.ok) {
    const msg = await res.text();
    throw new Error(`ingest failed (${res.status}): ${msg}`);
  }
  return res.json();
}

export async function ragIngestJob(jobId) {
  const res = await fetch(`${RAG_INGEST_BASE}/jobs/${encodeURIComponent(jobId)}`);
  if (!res.ok) throw new Error(`job lookup failed (${res.status})`);
  return res.json();
}

/**
 * List indexed documents. The store can hold thousands of sources, so callers
 * page via limit/offset and narrow with a `source` substring filter (applied
 * server-side across the whole store). Returns {documents, total, limit,
 * offset, source}.
 */
export async function ragIngestList({ limit, offset, source } = {}) {
  const params = new URLSearchParams();
  if (limit != null) params.set('limit', String(limit));
  if (offset != null) params.set('offset', String(offset));
  if (source) params.set('source', source);
  const qs = params.toString();
  const res = await fetch(`${RAG_INGEST_BASE}/documents${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw new Error(`list failed (${res.status})`);
  return res.json();
}

export async function ragIngestDelete(sourcePath) {
  const url = `${RAG_INGEST_BASE}/documents?source=${encodeURIComponent(sourcePath)}`;
  const res = await fetch(url, { method: 'DELETE' });
  if (!res.ok) throw new Error(`delete failed (${res.status})`);
  return res.json();
}

/**
 * Atomically delete chunks for many sources in a single request. The server
 * removes them in one statement, so it's all-or-nothing. Returns
 * {sources, removed} where `removed` is the total chunk count deleted.
 */
export async function ragIngestBatchDelete(sourcePaths) {
  const res = await fetch(`${RAG_INGEST_BASE}/documents/batch-delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sources: sourcePaths }),
  });
  if (!res.ok) throw new Error(`batch delete failed (${res.status})`);
  return res.json();
}

export async function ragIngestHealth() {
  try {
    const res = await fetch(`${RAG_INGEST_BASE}/health`);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    console.error('[rag-ingest] health failed:', err);
    return { ok: false, error: err?.message || 'unreachable' };
  }
}
