import { useCallback, useRef } from 'react';

export function useAppHandlers({
  checkStatus, refreshAgents, loadHistory, showToast,
  setShowConfig, setShowHistory, setShowHelp, setDeployPending,
  handleSubmit,
}) {
  const mountedRef = useRef(true);

  const handleToggleConfig   = useCallback(() => setShowConfig(v => !v), [setShowConfig]);
  const handleToggleHistory  = useCallback(() => setShowHistory(v => !v), [setShowHistory]);
  const handleOpenHelp       = useCallback(() => setShowHelp(true), [setShowHelp]);

  const handleDeployed = useCallback(() => {
    setShowConfig(false);
    setDeployPending(true);
    showToast('Swarm launching — waiting for health check…', 'info');
    const pollId = setInterval(async () => {
      const isOnline = await checkStatus();
      if (!mountedRef.current) { clearInterval(pollId); return; }
      if (isOnline) {
        clearInterval(pollId);
        setDeployPending(false);
        refreshAgents();
        loadHistory();
        showToast('Swarm online', 'success');
      }
    }, 2000);
    setTimeout(() => {
      if (mountedRef.current) { clearInterval(pollId); setDeployPending(false); }
    }, 90000);
  }, [checkStatus, refreshAgents, loadHistory, showToast, setShowConfig, setDeployPending]);

  const handleExpandProgrammer = useCallback((instruction) => handleSubmit(instruction, 0.2, {
    followup: true,
    contextPolicy: {
      include: ['original_prompt', 'final', 'programmer'],
      target_agent: 'programmer',
      max_context_chars: 24000,
    },
  }), [handleSubmit]);

  return {
    mountedRef,
    handleToggleConfig, handleToggleHistory, handleOpenHelp,
    handleDeployed, handleExpandProgrammer,
  };
}
