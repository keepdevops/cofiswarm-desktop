import React from 'react';
import './App.css';
import './styles/responsive.css';
import './themes/light.css';
import './themes/overdrive.css';
import './themes/synthwave.css';
import './themes/cobalt.css';
import './themes/greyscale.css';
import './themes/cvd-blue-orange.css';
import './themes/cvd-teal-charcoal.css';
import './themes/cvd-amber.css';
import './themes/cvd-light-blue-orange.css';
import './themes/cvd-light-tritanopia.css';
import './themes/cvd-light-amber.css';
import { useToast } from './components/ToastManager';
import { useAppCoreState } from './hooks/useAppCoreState';
import { useLayoutPreference } from './hooks/useLayoutPreference';
import { useSwarmPolling } from './hooks/useSwarmPolling';
import { useSubmitHandlers } from './hooks/useSubmitHandlers';
import { useSessionHandlers } from './hooks/useSessionHandlers';
import { useAppLayoutProps } from './hooks/useAppLayoutProps';
import { useAppHandlers } from './hooks/useAppHandlers';
import { useAppCallbacks } from './hooks/useAppCallbacks';
import { useAgentHealth } from './hooks/useAgentHealth';

import { LAYOUTS } from './layouts/registry';
import CofiCubeBadge from './components/CofiCubeBadge';

function App() {
  const showToast = useToast();

  const {
    responses, finalAnswer, loading, error, history, online, onlineKnown,
    submit, loadHistory, checkStatus,
    setResponses, setFinalAnswer, lastMeta, setLastMeta,
    currentSession, setCurrentSession,
    activeAgents, modes, activeMode, kvReadings, kvHistory, hostMemory,
    modeWarnings, refreshModes, refreshAgents, handleModeChange,
    memoryPressure,
    showHelp, setShowHelp,
  } = useAppCoreState({ showToast });

  const { layout, theme, setTheme } = useLayoutPreference();

  useSwarmPolling({ checkStatus, loadHistory, refreshAgents, refreshModes, online });

  const { handleSwitchSession, handleClearSession } = useSessionHandlers({
    setResponses, setFinalAnswer, setLastMeta, setCurrentSession, history,
  });

  const { onModeWarning, onMemoryPressureWarning } = useAppCallbacks({ showToast });

  const { byName: agentHealthByName } = useAgentHealth({ online });

  const { handleSubmit } = useSubmitHandlers({
    submit, loadHistory, currentSession, activeMode,
    activeAgents, modeWarnings, memoryPressure, hostMemory,
    kvReadings, agentHealthByName,
    onModeWarning, onMemoryPressureWarning,
  });

  const { handleOpenHelp, handleDeployed } = useAppHandlers({
    checkStatus, refreshAgents, loadHistory, showToast, setShowHelp,
  });

  const stageOutputs = Array.isArray(lastMeta?.stage_outputs) ? lastMeta.stage_outputs : [];

  const layoutProps = useAppLayoutProps({
    online, onlineKnown, activeAgents, hostMemory, activeMode, modes, handleModeChange, handleDeployed,
    kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, handleSubmit, handleClearSession, handleSwitchSession,
    theme, setTheme, showHelp, handleOpenHelp, setShowHelp,
  });

  const Layout = LAYOUTS[layout]?.component ?? LAYOUTS.coordinator.component;
  return (
    <>
      <Layout {...layoutProps} />
      <CofiCubeBadge />
    </>
  );
}

export default App;
