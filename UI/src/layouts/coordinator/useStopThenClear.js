import { useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';

/**
 * Stops a running prompt for the actions that end its session (Save As of a new
 * graph, Launch, Shutdown). Left going, its replies and session id would land in
 * the next prompt. Returns:
 *   stopRun()       stop, if anything runs; a failed stop is logged, never thrown
 *   stopThenClear() the same, then clear the session
 *   runStoppedRef   true once the current run was stopped; the Workspace shares it
 *                   so its transcript says so (useLiveRunCommit)
 *
 * Callers are async, so the latest props are read at call time through a ref.
 */
export function useStopThenClear({ loading, onStop, onClearSession }) {
  const latest = useRef(null);
  latest.current = { loading, onStop, onClearSession };
  const runStoppedRef = useRef(false);

  const stopRun = useCallback(() => {
    const { loading: running, onStop: stop } = latest.current;
    if (!running || !stop) return;
    const was = runStoppedRef.current;
    runStoppedRef.current = true;
    try {
      // Rendered before returning: an open transcript keeps the partial reply
      // before a clear can drop it.
      flushSync(() => stop());
    } catch (err) {
      runStoppedRef.current = was;
      console.error('CoordinatorLayout: stopping the run before ending its session failed:', err);
    }
  }, []);

  const stopThenClear = useCallback(() => {
    stopRun();
    latest.current.onClearSession?.();
  }, [stopRun]);

  return { stopRun, stopThenClear, runStoppedRef };
}
