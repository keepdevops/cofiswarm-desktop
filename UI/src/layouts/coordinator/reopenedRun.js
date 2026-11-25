import { useCallback, useRef, useState } from 'react';
import { PYTHON_ORCHESTRATE_MODES } from '../../utils/modeManifest';

/**
 * True when the session has history entries and every one is a Python-mode run
 * (`_orchestrate`, written by POST /api/history/entry). Those have no session record,
 * so the server has nothing to continue. Any entry without the exact mark may have one:
 * a C++ run, and a stopped one too (record_run saves both to the session).
 */
export function nothingToContinue(history, sessionId) {
  if (!Array.isArray(history) || typeof sessionId !== 'string' || !sessionId) return false;
  const entries = history.filter((e) => e?._session_id === sessionId);
  return entries.length > 0 && entries.every((e) => e._orchestrate === true);
}

/**
 * Whether the transcript is a reopened session whose answers the next prompt will not
 * carry. A C++ prompt sent in a session rules it out from then on: the server may hold
 * its run before history shows it (a stopped run is saved late) or without a run id.
 *
 * `reopen(id)` when a session is picked, `leave()` for a new transcript, `noteSend(mode)`
 * on each send.
 */
export function useReopenedRun({ history, currentSessionId, running }) {
  const [reopenedId, setReopenedId] = useState(null);
  const cppSentRef = useRef(new Set()); // session ids
  const reopen = useCallback((id) => setReopenedId(cppSentRef.current.has(id) ? null : id), []);
  const leave = useCallback(() => setReopenedId(null), []);
  const noteSend = useCallback((mode) => {
    if (PYTHON_ORCHESTRATE_MODES.has(mode)) return; // useSubmitHandlers' rule
    if (currentSessionId) cppSentRef.current.add(currentSessionId);
    setReopenedId(null);
  }, [currentSessionId]);
  const show = !running && reopenedId !== null && reopenedId === currentSessionId
    && nothingToContinue(history, reopenedId);
  return { show, reopen, leave, noteSend };
}
