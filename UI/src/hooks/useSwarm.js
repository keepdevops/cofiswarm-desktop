import { useState, useCallback, useEffect, useRef } from 'react';
import { fetchHistory, checkHealth } from '../api/client';
// Orchestrate: saveOrchestrateHistory, rag_chunks→ragMeta, timings — impl in useOrchestrateStream.js
import { useSwarmSubmit } from './useSwarmSubmit';
import { useTesHistory } from './useTesHistory';
import { useHistoryOutcomes } from './useHistoryOutcomes';
import { onSavedEdit } from './savedEdits';

export function useSwarm() {
  const [responses, setResponses]         = useState({});
  const [agentErrors, setAgentErrors]     = useState({});
  const [finalAnswer, setFinalAnswer]     = useState(null);
  const [lastMeta, setLastMeta]           = useState(null);
  const [currentSession, setCurrentSession] = useState(null);
  const [loading, setLoading]             = useState(false);
  const [error, setError]                 = useState(null);
  const [history, setHistory]             = useState([]);
  const [online, setOnline]               = useState(false);
  // False until the first status answer. `online` starts false too, so without
  // this a consumer cannot tell "offline" from "not checked yet".
  const [onlineKnown, setOnlineKnown]     = useState(false);

  const cancelRef = useRef(null);
  useEffect(() => () => { cancelRef.current?.(); }, []);
  // A stored engine switch used to send the run to a different route. Drop it
  // once; the roster decides which agents run.
  useEffect(() => {
    try { localStorage.removeItem('swarm.backend'); }
    catch (err) { console.error('[useSwarm] drop stale backend key failed:', err); }
  }, []);

  const { record: recordTes } = useTesHistory();

  const { submit } = useSwarmSubmit({
    currentSession, cancelRef,
    setLoading, setError, setResponses, setAgentErrors,
    setFinalAnswer, setLastMeta, setCurrentSession,
    onTes: recordTes,
  });

  // Stop the running prompt. Aborting the request closes the stream, and the
  // coordinator cancels its engines when the stream closes. What has arrived stays.
  const stop = useCallback(() => {
    const cancel = cancelRef.current;
    if (!cancel) return;
    cancelRef.current = null;
    cancel();
    setLoading(false);
  }, []);

  const { noteOutcome, noteEdit, mark, merge } = useHistoryOutcomes(setHistory);
  useEffect(() => onSavedEdit(noteEdit), [noteEdit]);

  const loadHistory = useCallback(async () => {
    const since = mark();
    try {
      const data = await fetchHistory();
      const entries = Array.isArray(data) ? merge(data, since) : [];
      if (entries) setHistory(entries);
      // Online is the health check's call alone (checkStatus). Setting it here
      // too made a failing /api/health and a working /api/history flip it back
      // and forth, and every flip re-ran the pollers.
      return data;
    } catch (err) {
      console.error('[useSwarm] loadHistory failed:', err);
      return [];
    }
  }, [mark, merge]);

  const checkStatus = useCallback(async () => {
    const isOnline = await checkHealth();
    setOnline(isOnline);
    setOnlineKnown(true);
    return isOnline;
  }, []);

  return {
    responses, agentErrors, finalAnswer, lastMeta, currentSession,
    loading, error, history, online, onlineKnown, submit, stop, loadHistory, noteOutcome, checkStatus,
    setResponses, setFinalAnswer, setLastMeta, setCurrentSession,
  };
}

export default useSwarm;
