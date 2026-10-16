import { useEffect, useState } from 'react';
import { fetchKvSlots } from '../api/swarmApi';

const KV_SLOTS_POLL_MS = 2000;

/**
 * Polls /api/kv/slots while `active` and the tab is visible.
 * Returns { servers, loading, error } — loading until the first answer.
 */
export function useKvSlots(active) {
  const [servers, setServers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);

  useEffect(() => {
    if (!active) {
      setServers([]);
      setLoading(true);
      setError(null);
      return undefined;
    }
    let cancelled = false;
    let id = 0;
    const tick = async () => {
      try {
        const data = await fetchKvSlots();
        if (cancelled) return;
        setServers(data);
        setError(null);
      } catch (err) {
        console.error('KV slots poll failed:', err);
        if (!cancelled) setError(err.message || String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    const stop = () => { clearInterval(id); id = 0; };
    const start = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      tick();
      id = setInterval(tick, KV_SLOTS_POLL_MS);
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
  }, [active]);

  return { servers, loading, error };
}
