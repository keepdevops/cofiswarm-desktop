import { useMemo } from 'react';

export function useAppLayoutProps({
  online, activeAgents, hostMemory, activeMode, modes, handleModeChange, handleDeployed,
  kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
  stageOutputs, history, handleSubmit, handleClearSession, handleSwitchSession,
  theme, setTheme, showHelp, handleOpenHelp, setShowHelp,
}) {
  return useMemo(() => ({
    online, activeAgents, hostMemory, activeMode, modes,
    onModeChange: handleModeChange,
    onDeployed: handleDeployed,
    kvReadings, kvHistory,
    responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history,
    onSubmit: handleSubmit,
    onClearSession: handleClearSession,
    onSwitchSession: handleSwitchSession,
    theme,
    onSetTheme: setTheme,
    showHelp,
    onOpenHelp: handleOpenHelp,
    onCloseHelp: () => setShowHelp(false),
  }), [
    online, activeAgents, hostMemory, activeMode, modes, handleModeChange, handleDeployed,
    kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, handleSubmit, handleClearSession, handleSwitchSession,
    theme, setTheme, showHelp, handleOpenHelp, setShowHelp,
  ]);
}
