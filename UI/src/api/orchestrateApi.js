import { isRefusedStatus, send } from './httpClient';
import { isHistorySaved } from './apiTypes';
export { submitOrchestrateStream, splitIntoChunks } from './orchestrateApi.stream';

const SAVE_TIMEOUT_MS = 15000;

/**
 * Persist an orchestrate run into the coordinator's shared history
 * so it appears in the conversation thread alongside streaming runs.
 * Never throws: failures are logged. `status` is 'failed' when the coordinator refused
 * it, and 'unknown' when its answer was lost or unreadable, so it may have been saved.
 * `sessionId` is the run's own session, to reopen it by; null when the answer names none.
 * `lessons` are the run ids of the lessons the run was given, sent only when there are any.
 * @returns {Promise<{runId: string|null, sessionId: string|null, status: 'saved'|'failed'|'unknown'}>}
 */
export async function saveOrchestrateHistory({ prompt, result, mode, sessionId, temperature = 0.2, saveToRag, lessons }) {
  try {
    const res = await send(`/history/entry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt, result, mode, session_id: sessionId, temperature,
        ...(saveToRag === false ? { save_to_rag: false } : {}),
        ...(Array.isArray(lessons) && lessons.length > 0 ? { lessons } : {}),
      }),
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error('[orchestrate] history save failed:', res.status);
      return { runId: null, sessionId: null, status: isRefusedStatus(res.status) ? 'failed' : 'unknown' };
    }
    const data = await res.json();
    if (isHistorySaved(data)) {
      const named = typeof data.session_id === 'string' && data.session_id !== '';
      if (!named) console.error('[orchestrate] history save: the answer has no session id:', data);
      return { runId: data.run_id, sessionId: named ? data.session_id : null, status: 'saved' };
    }
    console.error('[orchestrate] history save: the answer has no run id:', data);
  } catch (err) {
    console.error('[orchestrate] history save network error or unreadable answer:', err);
  }
  return { runId: null, sessionId: null, status: 'unknown' };
}

/**
 * Persist an in-editor edit of a past coordinator reply back into history.
 * Addresses the entry by its stable `runId` (_run_id) and overwrites `_final`.
 * Never throws: failures are logged, so a bad network call can't wedge the
 * editor — the edit still stands in the local transcript.
 * @returns {Promise<'saved'|'failed'|'unknown'>} as above; 'saved' only when the answer is for this run
 */
export async function updateOrchestrateHistory({ runId, result }) {
  if (!runId) {
    console.error('[orchestrate] history edit skipped: missing runId');
    return 'failed';
  }
  try {
    const res = await send(`/history/${encodeURIComponent(runId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ result }),
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error('[orchestrate] history edit save failed:', res.status);
      return isRefusedStatus(res.status) ? 'failed' : 'unknown';
    }
    const data = await res.json();
    if (isHistorySaved(data) && data.run_id === runId) return 'saved';
    console.error('[orchestrate] history edit: unexpected answer:', data);
  } catch (err) {
    console.error('[orchestrate] history edit network error or unreadable answer:', err);
  }
  return 'unknown';
}
