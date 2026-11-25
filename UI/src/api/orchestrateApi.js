import { send } from './httpClient';
import { isObject } from './apiTypes';
export { submitOrchestrateStream, splitIntoChunks } from './orchestrateApi.stream';

/**
 * Persist an orchestrate run into the coordinator's shared history
 * so it appears in the conversation thread alongside streaming runs.
 * Never throws: failures are logged. Resolves the run id, or null if not saved.
 * @returns {Promise<string|null>}
 */
export async function saveOrchestrateHistory({ prompt, result, mode, sessionId, temperature = 0.2, saveToRag }) {
  try {
    const res = await send(`/history/entry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt, result, mode, session_id: sessionId, temperature,
        ...(saveToRag === false ? { save_to_rag: false } : {}),
      }),
    });
    if (!res.ok) {
      console.error('[orchestrate] history save failed:', res.status);
      return null;
    }
    const data = await res.json();
    if (isObject(data) && typeof data.run_id === 'string' && data.run_id) return data.run_id;
    console.error('[orchestrate] history save: the answer has no run id:', data);
  } catch (err) {
    console.error('[orchestrate] history save network error or unreadable answer:', err);
  }
  return null;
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
    const res = await send(`/history/${encodeURIComponent(runId)}`, {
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

