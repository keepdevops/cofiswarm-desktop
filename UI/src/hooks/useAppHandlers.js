import { useCallback, useEffect, useRef } from 'react';

export function useAppHandlers({
  checkStatus, refreshAgents, loadHistory, showToast, setShowHelp,
}) {
  const mountedRef = useRef(true);
  // Cleared on unmount, so a launch's health wait stops with the app instead of
  // polling on until its 90 s cap. Set again on mount for StrictMode's remount.
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleOpenHelp = useCallback(() => setShowHelp(true), [setShowHelp]);

  const handleDeployed = useCallback(() => {
    showToast('Swarm launching — waiting for health check…', 'info');
    const pollId = setInterval(async () => {
      const isOnline = await checkStatus();
      if (!mountedRef.current) { clearInterval(pollId); return; }
      if (isOnline) {
        clearInterval(pollId);
        refreshAgents();
        loadHistory();
        showToast('Swarm online', 'success');
      }
    }, 2000);
    setTimeout(() => {
      if (mountedRef.current) clearInterval(pollId);
    }, 90000);
  }, [checkStatus, refreshAgents, loadHistory, showToast]);

  return { handleOpenHelp, handleDeployed };
}
