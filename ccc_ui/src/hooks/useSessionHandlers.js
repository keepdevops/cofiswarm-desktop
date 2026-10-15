import { useCallback } from 'react';

export function useSessionHandlers({ setResponses, setFinalAnswer, setLastMeta, setCurrentSession, history }) {
  const handleSwitchSession = useCallback((sessionId) => {
    const entries = history.filter(e => e._session_id === sessionId);
    if (!entries.length) return;
    const last = entries[entries.length - 1];
    setCurrentSession({ sessionId, runId: last._run_id });
    setResponses({});
    setFinalAnswer(last._final || null);
    setLastMeta(null);
  }, [history, setCurrentSession, setResponses, setFinalAnswer, setLastMeta]);

  const handleClearSession = useCallback(() => {
    setCurrentSession(null);
    setResponses({});
    setFinalAnswer(null);
    setLastMeta(null);
  }, [setCurrentSession, setResponses, setFinalAnswer, setLastMeta]);

  return { handleSwitchSession, handleClearSession };
}
