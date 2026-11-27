import { ApiError, send } from './httpClient';
import { isLessonWritten, isLessonPage, isLessonDeleted, count } from './apiTypes';

// The writer agent answers first, then the lessons store: give it time (the proxy's read timeout).
const WRITE_TIMEOUT_MS = 300000;
const READ_TIMEOUT_MS = 35000;  // the coordinator gives the store 5 s, or 30 s behind a queued write

function fail(message, detail) {
  const err = new ApiError(message, detail);
  console.error(`[lessonsApi] ${message}`, ...(detail?.cause === undefined ? [] : [detail.cause]));
  return err;
}

// The coordinator's reason, from an { error } body; empty when there is none.
function reasonIn(text) {
  try {
    const body = JSON.parse(text);
    return typeof body?.error === 'string' ? body.error : '';
  } catch (err) {
    console.error('[lessonsApi] the refusal is not JSON:', err);
    return '';
  }
}

// One request, read as JSON. Logs and throws ApiError whose message says why (`what`
// names the action) and whose status is the HTTP status, 0 for none.
// `maybe` is for a write or delete that may still land: with no answer, a timeout or a
// 504 the message is that sentence or the coordinator's own reason, never "<what>: ...".
async function exchange(what, url, init, { timeoutMs = READ_TIMEOUT_MS, maybe = '' } = {}) {
  let response;
  try {
    response = await send(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (cause) {
    throw fail(maybe || `${what}: the coordinator did not answer`, { url, cause });
  }
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    throw fail(`${what}: the answer was cut off`, { status: response.status, url, cause });
  }
  if (!response.ok) {
    const reason = reasonIn(text) || `HTTP ${response.status}`;
    const message = maybe && response.status === 504 ? reason : `${what}: ${reason}`;
    throw fail(message, { status: response.status, url, cause: text });
  }
  try {
    return { data: JSON.parse(text), status: response.status };
  } catch (cause) {
    throw fail(`${what}: the answer is not JSON`, { status: response.status, url, cause });
  }
}

/**
 * Ask the coordinator to write a lesson from a run the user upvoted. Logs and throws
 * ApiError (status: the HTTP status, 0 for none) whose message says why, unless a
 * lesson was saved or the writer found nothing reusable (lesson null). With no answer,
 * a timeout or a 504 the lesson may still be saved, and the message says so.
 * @param {string} runId
 * @returns {Promise<{lesson: string|null, agent: string}>}
 */
export async function writeLesson(runId) {
  if (typeof runId !== 'string' || !runId) throw fail('Lesson not saved: missing run id');
  const url = `/lessons/${encodeURIComponent(runId)}`;
  const { data, status } = await exchange('Lesson not saved', url, { method: 'POST' },
    { timeoutMs: WRITE_TIMEOUT_MS, maybe: 'the lesson may still be saved' });
  if (!isLessonWritten(data)) throw fail('Lesson not saved: unexpected answer', { status, url, cause: data });
  return { lesson: data.lesson, agent: data.agent };
}

/**
 * One page of the saved lessons, newest first.
 * @param {{limit?: number, offset?: number}} [paging] limit >= 1, offset >= 0; the store bounds them
 * @returns {Promise<{lessons: object[], total: number, limit: number, offset: number}>}
 */
export async function listLessons({ limit, offset } = {}) {
  for (const [name, value] of [['limit', limit], ['offset', offset]]) {
    if (value !== undefined && !(count(value) && (name !== 'limit' || value >= 1))) {
      throw fail(`Lessons not loaded: ${name} must be an integer of at least ${name === 'limit' ? 1 : 0}`);
    }
  }
  const query = new URLSearchParams();
  if (limit !== undefined) query.set('limit', String(limit));
  if (offset !== undefined) query.set('offset', String(offset));
  const url = `/lessons${query.size ? `?${query}` : ''}`;
  const { data, status } = await exchange('Lessons not loaded', url, { method: 'GET' });
  if (!isLessonPage(data)) throw fail('Lessons not loaded: unexpected answer', { status, url, cause: data });
  return data;
}

/**
 * Delete one run's lesson. The run's upvote stays.
 * @param {string} runId
 * @returns {Promise<{deleted: boolean}>} false when there was no lesson to delete
 */
export async function deleteLesson(runId) {
  if (typeof runId !== 'string' || !runId) throw fail('Lesson not deleted: missing run id');
  const url = `/lessons/${encodeURIComponent(runId)}`;
  const { data, status } = await exchange('Lesson not deleted', url, { method: 'DELETE' }, { maybe: 'the lesson may still be deleted' });
  if (!isLessonDeleted(data)) throw fail('Lesson not deleted: unexpected answer', { status, url, cause: data });
  return { deleted: data.deleted };
}
