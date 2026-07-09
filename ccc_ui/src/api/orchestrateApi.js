import { API_BASE } from './base';
export { submitOrchestrateStream, splitIntoChunks } from './orchestrateApi.stream';

/**
 * Persist an orchestrate run into the coordinator's shared history
 * so it appears in the conversation thread alongside streaming runs.
 */
export async function saveOrchestrateHistory({ prompt, result, mode, sessionId, temperature = 0.2 }) {
  try {
    const res = await fetch(`${API_BASE}/api/history/entry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, result, mode, session_id: sessionId, temperature }),
    });
    if (!res.ok) {
      console.error('[orchestrate] history save failed:', res.status);
    }
  } catch (err) {
    console.error('[orchestrate] history save network error:', err);
  }
}

/**
 * Persist an in-editor edit of a past coordinator reply back into history.
 * Addresses the entry by its stable `runId` (_run_id) and overwrites `_final`.
 * Fire-and-forget: failures are logged, never thrown, so a bad network call
 * can't wedge the editor — the edit still stands in the local transcript.
 */
export async function updateOrchestrateHistory({ runId, result }) {
  if (!runId) {
    console.error('[orchestrate] history edit skipped: missing runId');
    return;
  }
  try {
    const res = await fetch(`${API_BASE}/api/history/${encodeURIComponent(runId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ result }),
    });
    if (!res.ok) {
      console.error('[orchestrate] history edit save failed:', res.status);
    }
  } catch (err) {
    console.error('[orchestrate] history edit network error:', err);
  }
}

/**
 * POST /api/orchestrate — blocking JSON call to the Python mode dispatcher.
 * Returns { result, session_id, mode, meta }.
 * opts: { useRag, ragTopK, ragMinScore } — forwarded for server-side RAG retrieval.
 */
export async function submitOrchestrate(mode, prompt, params = {}, opts = {}) {
  const body = { mode, prompt, params };
  if (opts.useRag) {
    body.use_rag = true;
    if (opts.ragTopK) body.rag_top_k = opts.ragTopK;
    if (typeof opts.ragMinScore === 'number') body.rag_min_score = opts.ragMinScore;
    if (opts.ragRerank) body.rag_rerank = true;
    if (Array.isArray(opts.ragSources) && opts.ragSources.length > 0)
      body.rag_sources = opts.ragSources;
  }
  let res;
  try {
    res = await fetch(`${API_BASE}/api/orchestrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.error('[orchestrate] network error:', err);
    throw new Error(`Orchestrate network error: ${err.message}`);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const msg = body.error || `orchestrate HTTP ${res.status}`;
    console.error('[orchestrate] server error:', msg);
    throw new Error(msg);
  }
  return res.json();
}
