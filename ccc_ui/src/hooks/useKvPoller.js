import { useEffect, useState } from 'react';
import { fetchKvPressure } from '../api/swarmApi';

const KV_POLL_MS = 1000;

/** Polls /api/pressure once a second while online and the tab is visible. */
export function useKvPoller(online) {
  const [kvReadings, setKvReadings]       = useState([]);
  const [kvFetchFailed, setKvFetchFailed] = useState(false);

  useEffect(() => {
    if (!online) {
      setKvReadings([]);
      setKvFetchFailed(false);
      return undefined;
    }
    let cancelled = false;
    let id = 0;
    const tick = async () => {
      try {
        const data = await fetchKvPressure();
        if (cancelled) return;
        setKvReadings(Array.isArray(data) ? data : []);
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
