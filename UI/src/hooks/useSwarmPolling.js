import { useEffect, useRef } from 'react';

const POLL_INTERVAL_MS = 10000;

// One status check on mount and every 10 s; agents and modes ride along only
// while online. `online` is read through a ref, not listed as a dependency:
// re-running the effect on every change fired an immediate checkStatus, so a
// stack whose /api/health fails while other routes answer flapped online and
// polled as fast as the network allowed.
export function useSwarmPolling({ checkStatus, loadHistory, refreshAgents, refreshModes, online }) {
  const onlineRef = useRef(online);
  onlineRef.current = online;

  useEffect(() => {
    checkStatus();
    loadHistory();
    refreshAgents();
    refreshModes();
    const interval = setInterval(() => {
      checkStatus();
      if (onlineRef.current) { refreshAgents(); refreshModes(); }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [checkStatus, loadHistory, refreshAgents, refreshModes]);

  // Coming online (not every render while online): catch up once.
  const wasOnline = useRef(online);
  useEffect(() => {
    const rose = online && !wasOnline.current;
    wasOnline.current = online;
    if (!rose) return;
    loadHistory();
    refreshAgents();
    refreshModes();
  }, [online, loadHistory, refreshAgents, refreshModes]);
}
