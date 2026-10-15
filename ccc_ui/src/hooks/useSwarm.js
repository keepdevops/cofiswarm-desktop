import { useState, useCallback, useEffect, useRef } from 'react';
import { fetchHistory, checkHealth } from '../api/swarmApi';
// Orchestrate: saveOrchestrateHistory, rag_chunks→ragMeta, timings — impl in useOrchestrateStream.js
import { useSwarmSubmit } from './useSwarmSubmit';

export function useSwarm() {
  const [responses, setResponses]         = useState({});
  const [finalAnswer, setFinalAnswer]     = useState(null);
  const [lastMeta, setLastMeta]           = useState(null);
  const [currentSession, setCurrentSession] = useState(null);
  const [loading, setLoading]             = useState(false);
  const [error, setError]                 = useState(null);
  const [history, setHistory]             = useState([]);
  const [online, setOnline]               = useState(false);
  const [backend] = useState(() =>
    (typeof window !== 'undefined' && localStorage.getItem('swarm.backend')) || 'llama'
  );

  const cancelRef = useRef(null);
  useEffect(() => () => { cancelRef.current?.(); }, []);

  const { submit } = useSwarmSubmit({
    currentSession, backend, cancelRef,
    setLoading, setError, setResponses,
    setFinalAnswer, setLastMeta, setCurrentSession,
  });

  const loadHistory = useCallback(async () => {
    try {
      const data = await fetchHistory();
      setHistory(Array.isArray(data) ? data : []);
      setOnline(true);
      return data;
    } catch (err) {
      console.error('[useSwarm] loadHistory failed:', err);
      return [];
    }
  }, []);

  const checkStatus = useCallback(async () => {
    const isOnline = await checkHealth();
    setOnline(isOnline);
    return isOnline;
  }, []);

  return {
    responses, finalAnswer, lastMeta, currentSession,
    loading, error, history, online, submit, loadHistory, checkStatus,
    setResponses, setFinalAnswer, setLastMeta, setCurrentSession,
    backend,
  };
}

export default useSwarm;
