import { useSyncExternalStore } from 'react';
import { updateOrchestrateHistory } from '../../api/client';
import { publishSavedEdit } from '../../hooks/savedEdits';

// Saves of edited replies, by run id. They outlive the Workspace: switching session or
// screen must not lose a queued edit, or the alert of one that failed.

/** Failed edits kept, with their text; past this the oldest is dropped (logged). */
export const MAX_UNSAVED = 200;

// One PUT per run at a time: { sending, queued, saved }, where `queued` is the latest text not
// sent yet, and `saved` the latest the server confirmed. So the newest text is always the
// last one sent.
const inFlight = new Map();
// Runs whose newest edit was not saved: { status: 'failed' | 'unknown', text }.
const failures = new Map();
const listeners = new Set();

function noteFailure(runId, status, text) {
  failures.delete(runId);
  failures.set(runId, { status, text });
  if (failures.size <= MAX_UNSAVED) return;
  const [oldest] = failures.keys();
  failures.delete(oldest);
  console.error(`replyEditSaves: too many unsaved edits; the edit of ${oldest} is forgotten`);
}

async function drain(runId, save) {
  for (;;) {
    let status;
    try {
      status = await updateOrchestrateHistory({ runId, result: save.sending });
    } catch (err) {
      console.error(`replyEditSaves: saving the edit of ${runId} failed:`, err);
      status = 'unknown';
    }
    if (status === 'saved') save.saved = save.sending;
    const { queued } = save;
    // After a failure the queued text goes out even if unchanged: the user asked again.
    if (queued === undefined || (status === 'saved' && queued === save.sending)) {
      inFlight.delete(runId);
      if (status === 'saved') failures.delete(runId);
      else noteFailure(runId, status, save.sending);
      if (save.saved !== undefined) publishSavedEdit(runId, save.saved);
      listeners.forEach((listener) => listener());
      return;
    }
    save.sending = queued;
    save.queued = undefined;
  }
}

/** Save an edit now, or once the run's save under way settles. Only the latest waits. */
export function saveEdit(runId, text) {
  const save = inFlight.get(runId);
  if (save) {
    save.queued = text;
    return;
  }
  const next = { sending: text, queued: undefined };
  inFlight.set(runId, next);
  drain(runId, next);
}

/** The run's newest edit while it is not confirmed saved, else undefined. */
export function unsavedText(runId) {
  const save = inFlight.get(runId);
  return save ? save.queued ?? save.sending : failures.get(runId)?.text;
}

/** How the run's newest settled edit failed: 'failed', 'unknown' (it may be saved), or null. */
export const editSaveStatus = (runId) => failures.get(runId)?.status ?? null;

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEditSaveStatus(runId) {
  return useSyncExternalStore(subscribe, () => editSaveStatus(runId));
}
