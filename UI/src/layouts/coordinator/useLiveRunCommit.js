import { useCallback, useEffect, useRef } from 'react';
import { NO_OUTPUT_TEXT, stoppedReply } from './workspaceSession';

/**
 * When a live run settles (loading falls, text or error arrived), commit the
 * result into the transcript and stop showing the streaming block. A run the
 * user stopped keeps what had arrived and says it is incomplete.
 *
 * Returns `begin()` for each send, `stop()` for the Stop button and `abandon()`
 * for leaving the transcript while a run is going.
 */
export function useLiveRunCommit({
  hiddenLive, awaiting, loading, error, liveText, sentPromptRef, setMessages, setAwaiting, onStop,
}) {
  const runStartedRef = useRef(false); // `loading` has risen for the pending send
  const stoppedRef = useRef(false);    // the user pressed Stop on the pending send

  useEffect(() => {
    if (loading) runStartedRef.current = true;
    if (hiddenLive || !awaiting || loading) return;
    let text = error ? `⚠ ${error}` : liveText;
    if (stoppedRef.current) {
      text = stoppedReply(text);
    } else if (!text) {
      // Not started yet: `loading` just hasn't risen. Started and settled with
      // nothing: say so, or the composer waits forever.
      if (!runStartedRef.current) return;
      console.error('Workspace: run finished with no output and no error.');
      text = NO_OUTPUT_TEXT;
    }
    const plain = !error && !stoppedRef.current && text !== NO_OUTPUT_TEXT;
    stoppedRef.current = false;
    setMessages((m) => [...m, { id: `c${m.length}`, from: 'coordinator', text,
      livePrompt: plain ? sentPromptRef.current : undefined }]);
    setAwaiting(false);
  }, [hiddenLive, awaiting, loading, error, liveText, sentPromptRef, setMessages, setAwaiting]);

  const begin = useCallback(() => { runStartedRef.current = false; stoppedRef.current = false; }, []);

  const stop = useCallback(() => {
    if (!onStop) return;
    stoppedRef.current = true;
    try { onStop(); } catch (err) {
      console.error('Workspace: stopping the run failed:', err);
    }
  }, [onStop]);

  // Leaving the run's transcript (switching session): stop it, mark nothing. A run
  // left going sends its session id later and would take over the picked session.
  const abandon = useCallback(() => {
    if (!awaiting || !onStop) return;
    try { onStop(); } catch (err) {
      console.error('Workspace: stopping the run before switching session failed:', err);
    }
  }, [awaiting, onStop]);

  return { begin, stop, abandon };
}
