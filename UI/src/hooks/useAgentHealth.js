import { useState, useEffect, useRef } from 'react';
import { fetchAgentHealth } from '../api/client';

const POLL_MS = 5000;

export function useAgentHealth({ online }) {
  const [byName, setByName] = useState({});
  const timerRef = useRef(null);

  useEffect(() => {
    if (!online) { setByName({}); return; }
    let cancelled = false;
    const poll = async () => {
      // The API client logs failures and returns null; keep the last reading then.
      const byAgent = await fetchAgentHealth();
      if (!cancelled && byAgent) setByName(byAgent);
      if (!cancelled) timerRef.current = setTimeout(poll, POLL_MS);
    };
    poll();
    return () => {
      cancelled = true;
      clearTimeout(timerRef.current);
    };
  }, [online]);

  return { byName };
}
