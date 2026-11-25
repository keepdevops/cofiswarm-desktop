import { useMemo } from 'react';

export function useAppLayoutProps({
  online, onlineKnown, activeAgents, hostMemory, activeMode, modes, handleModeChange, handleDeployed,
  kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
  stageOutputs, history, handleSubmit, stop, loadHistory, noteOutcome, handleClearSession, handleSwitchSession,
  theme, setTheme, showHelp, handleOpenHelp, setShowHelp,
}) {
  return useMemo(() => ({
    online, onlineKnown, activeAgents, hostMemory, activeMode, modes,
    onModeChange: handleModeChange,
    onDeployed: handleDeployed,
    kvReadings, kvHistory,
    responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history,
    onSubmit: handleSubmit,
    onStop: stop,
    onRefreshHistory: loadHistory,
    onRunOutcome: noteOutcome,
    onClearSession: handleClearSession,
    onSwitchSession: handleSwitchSession,
    theme,
    onSetTheme: setTheme,
    showHelp,
    onOpenHelp: handleOpenHelp,
    onCloseHelp: () => setShowHelp(false),
  }), [
    online, onlineKnown, activeAgents, hostMemory, activeMode, modes, handleModeChange, handleDeployed,
    kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, handleSubmit, stop, loadHistory, noteOutcome, handleClearSession, handleSwitchSession,
    theme, setTheme, showHelp, handleOpenHelp, setShowHelp,
  ]);
}
