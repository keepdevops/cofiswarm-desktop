import { useEffect, useRef, useState } from 'react';
import { fetchKvPressure, fetchOrchestratePressure } from '../api/swarmApi';
import { applyMlxDecay, mergePressure } from '../utils/mlxPressure';

const KV_POLL_MS = 1000;

/**
 * Polls /api/pressure and /api/orchestrate/pressure once a second while online
 * and the tab is visible. MLX readings from both are merged (Python modes only
 * show in the second) and their peaks held for MLX_DECAY_MS.
 */
export function useKvPoller(online) {
  const [kvReadings, setKvReadings]       = useState([]);
  const [kvFetchFailed, setKvFetchFailed] = useState(false);
  const mlxPeaks = useRef(new Map());

  useEffect(() => {
    if (!online) {
      mlxPeaks.current.clear();
      setKvReadings([]);
      setKvFetchFailed(false);
      return undefined;
    }
    let cancelled = false;
    let id = 0;
    const tick = async () => {
      try {
        const [data, sidecar] = await Promise.all([fetchKvPressure(), fetchOrchestratePressure()]);
        if (cancelled) return;
        const merged = mergePressure(Array.isArray(data) ? data : [], sidecar);
        setKvReadings(applyMlxDecay(merged, mlxPeaks.current, Date.now()));
        setKvFetchFailed(false);
      } catch (err) {
        console.error('KV pressure poll failed:', err);
        if (!cancelled) setKvFetchFailed(true);
      }
    };
    const stop = () => { clearInterval(id); id = 0; };
    const start = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      tick();
      id = setInterval(tick, KV_POLL_MS);
    };
    const onVisibility = () => {
      stop();
      if (typeof document === 'undefined' || !document.hidden) start();
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [online]);

  return { kvReadings, kvFetchFailed };
}
