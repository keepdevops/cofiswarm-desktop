import { ApiError, send } from './httpClient';
import { isLessonWritten, isLessonPage, isLessonDeleted } from './apiTypes';

// The writer agent answers first, then the lessons store: give it time.
const WRITE_TIMEOUT_MS = 180000;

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

/**
 * Ask the coordinator to write a lesson from a run the user upvoted. Logs and throws
 * ApiError (status: the HTTP status, 0 for none) whose message says why, unless a
 * lesson was saved or the writer found nothing reusable (lesson null).
 * @param {string} runId
 * @returns {Promise<{lesson: string|null, agent: string}>}
 */
export async function writeLesson(runId) {
  if (typeof runId !== 'string' || !runId) throw fail('Lesson not saved: missing run id');
  const url = `/lessons/${encodeURIComponent(runId)}`;
  let response;
  try {
    response = await send(url, { method: 'POST', signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) });
  } catch (cause) {
    const why = cause?.name === 'TimeoutError' ? 'it timed out' : 'the coordinator did not answer';
    throw fail(`Lesson not saved: ${why}`, { url, cause });
  }
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    throw fail('Lesson not saved: the answer was cut off', { status: response.status, url, cause });
  }
  if (!response.ok) {
    const reason = reasonIn(text) || `HTTP ${response.status}`;
    // 504: the store may still keep the lesson. Say that, and do not call it unsaved.
    const message = response.status === 504 ? reason : `Lesson not saved: ${reason}`;
    throw fail(message, { status: response.status, url, cause: text });
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (cause) {
    throw fail('Lesson not saved: the answer is not JSON', { status: response.status, url, cause });
  }
  if (!isLessonWritten(data)) throw fail('Lesson not saved: unexpected answer', { status: response.status, url, cause: data });
  return { lesson: data.lesson, agent: data.agent };
}

const READ_TIMEOUT_MS = 35000;  // the coordinator gives the store 5 s, or 30 s behind a queued write

const isCount = (n) => Number.isInteger(n) && n >= 0;

// One request, read as JSON. Logs and throws ApiError whose message says why (`what`
// names the action) and whose status is the HTTP status, 0 for none.
async function exchange(what, url, init, { keepReason = [] } = {}) {
  let response;
  try {
    response = await send(url, { ...init, signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  } catch (cause) {
    throw fail(`${what}: the coordinator did not answer`, { url, cause });
  }
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    throw fail(`${what}: the answer was cut off`, { status: response.status, url, cause });
  }
  if (!response.ok) {
    const reason = reasonIn(text) || `HTTP ${response.status}`;
    // A status in keepReason says the call may still have landed: the reason alone, not "<what>: ".
    const message = keepReason.includes(response.status) ? reason : `${what}: ${reason}`;
    throw fail(message, { status: response.status, url, cause: text });
  }
  try {
    return { data: JSON.parse(text), status: response.status };
  } catch (cause) {
    throw fail(`${what}: the answer is not JSON`, { status: response.status, url, cause });
  }
}

/**
 * One page of the saved lessons, newest first.
 * @param {{limit?: number, offset?: number}} [paging] limit >= 1, offset >= 0; the store bounds them
 * @returns {Promise<{lessons: object[], total: number, limit: number, offset: number}>}
 */
export async function listLessons({ limit, offset } = {}) {
  for (const [name, value] of [['limit', limit], ['offset', offset]]) {
    if (value !== undefined && !(isCount(value) && (name !== 'limit' || value >= 1))) {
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
  const { data, status } = await exchange('Lesson not deleted', url, { method: 'DELETE' }, { keepReason: [504] });
  if (!isLessonDeleted(data)) throw fail('Lesson not deleted: unexpected answer', { status, url, cause: data });
  return { deleted: data.deleted };
}
