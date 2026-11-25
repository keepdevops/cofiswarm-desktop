import { ApiError, send } from './httpClient';
import { isRunOutcomeSaved, isVerdict } from './apiTypes';

const SAVE_TIMEOUT_MS = 15000;

function fail(message, detail) {
  const err = new ApiError(message, detail);
  console.error(`[outcomesApi] ${message}`, ...(detail?.cause === undefined ? [] : [detail.cause]));
  return err;
}

/**
 * Record the user's verdict on a run; null clears it. Logs and throws ApiError
 * (status: the HTTP status, 0 for none) unless the coordinator confirms that this verdict was stored for this run.
 * @param {string} runId
 * @param {import('./apiTypes').Verdict} verdict
 * @returns {Promise<{outcome: import('./apiTypes').Verdict, previous: import('./apiTypes').Verdict}>}
 */
export async function setRunOutcome(runId, verdict) {
  if (typeof runId !== 'string' || !runId) throw fail('vote refused: missing runId');
  if (!isVerdict(verdict)) throw fail(`vote refused: verdict ${String(verdict)}`);
  const url = `/history/${encodeURIComponent(runId)}/outcome`;
  let response;
  try {
    response = await send(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verdict, source: 'user' }),
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
    });
  } catch (cause) {
    const why = cause?.name === 'TimeoutError' ? 'timed out' : 'network error';
    throw fail(`PUT ${url} failed: ${why}`, { url, cause });
  }
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    throw fail(`PUT ${url} failed: the answer was cut off or timed out`, { status: response.status, url, cause });
  }
  // The body says why the vote was refused; log it as it came.
  if (!response.ok) throw fail(`PUT ${url} failed: HTTP ${response.status}`, { status: response.status, url, cause: text });
  let data;
  try {
    data = JSON.parse(text);
  } catch (cause) {
    throw fail(`PUT ${url}: the answer is not JSON`, { status: response.status, url, cause });
  }
  if (!isRunOutcomeSaved(data) || data.run_id !== runId || data.outcome !== verdict) {
    throw fail(`PUT ${url}: unexpected answer`, { status: response.status, url, cause: data });
  }
  return { outcome: data.outcome, previous: data.previous };
}
