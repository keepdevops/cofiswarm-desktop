import { useCallback, useEffect, useRef } from 'react';
import { messageId, NO_OUTPUT_TEXT, stoppedReply } from './workspaceSession';

/**
 * When a live run settles (loading falls, text or error arrived), commit the
 * result into the transcript and stop showing the streaming block. A run the
 * user stopped keeps what had arrived and says it is incomplete.
 *
 * `run` is the run's record, whose `runId` says which history entry the reply is
 * (replyRunLink.js). Every reply also keeps it as `saveRun`, for ReplySaveNotes:
 * a run that ended in an error is saved too.
 *
 * Returns `begin()` for each send (it gives the send time), `stop()` for the Stop button and `abandon()`
 * for leaving the transcript while a run is going.
 */
export function useLiveRunCommit({
  hiddenLive, awaiting, loading, error, liveText, sentPromptRef, setMessages, setAwaiting, onStop, runStoppedRef, run,
}) {
  const sentAtRef = useRef(0);
  const runStartedRef = useRef(false); // `loading` has risen for the pending send
  // The pending send's reply is in the transcript. A session cleared straight after
  // can render before `awaiting` falls, and must not commit a second, empty reply.
  const committedRef = useRef(false);
  // The pending send was stopped: by Stop here, or by the layout (useStopThenClear).
  const ownStoppedRef = useRef(false);
  const stoppedRef = runStoppedRef || ownStoppedRef;

  useEffect(() => {
    if (loading) runStartedRef.current = true;
    if (hiddenLive || !awaiting || loading || committedRef.current) return;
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
    committedRef.current = true;
    const id = messageId('c');
    setMessages((m) => [...m, { id, from: 'coordinator', text,
      saveRun: runStartedRef.current ? run : undefined, // not started: `run` is the previous one
      ...(plain ? { livePrompt: sentPromptRef.current, sentAt: sentAtRef.current, run } : {}) }]);
    setAwaiting(false);
  }, [hiddenLive, awaiting, loading, error, liveText, sentPromptRef, setMessages, setAwaiting, stoppedRef, run]);

  const begin = useCallback(() => {
    sentAtRef.current = Date.now();
    runStartedRef.current = false;
    stoppedRef.current = false;
    committedRef.current = false;
    return sentAtRef.current;
  }, [stoppedRef]);

  const stop = useCallback(() => {
    if (!onStop) return;
    stoppedRef.current = true;
    try { onStop(); } catch (err) {
      console.error('Workspace: stopping the run failed:', err);
    }
  }, [onStop, stoppedRef]);

  // Leaving the run's transcript (New Prompt, a created graph's reset, switching
  // session): stop it, mark nothing. A run left going would show its replies in the
  // next session and take it over with its session id. `loading`, not `awaiting`:
  // the run may outlive the transcript that sent it (Configure and back).
  const abandon = useCallback(() => {
    if (!loading || !onStop) return;
    try { onStop(); } catch (err) {
      console.error('Workspace: stopping the run before leaving it failed:', err);
    }
  }, [loading, onStop]);

  return { begin, stop, abandon };
}
