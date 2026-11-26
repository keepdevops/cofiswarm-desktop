import { ApiError, send } from './httpClient';
import { isLessonWritten } from './apiTypes';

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
