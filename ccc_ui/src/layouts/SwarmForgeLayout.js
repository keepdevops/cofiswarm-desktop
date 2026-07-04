import React, { useMemo, useCallback, useState, useEffect } from 'react';
import './brewlate.css';
import './brewlate-themes.css';
import './swarmforge.css';
import { useDeploy } from '../components/SwarmConfig.deploy';
import { useBrewlateLayout } from './useBrewlateLayout';
import { useBrewConfig } from './useBrewConfig';
import BrewHeader from './BrewHeader';
import BrewConfigPanel from './BrewConfigPanel';
import BrewConfigUnavailable from './BrewConfigUnavailable';
import BrewHistoryDropdown from './BrewHistoryDropdown';
import BrewOverlays from './BrewOverlays';
import { RIGHT_TABS } from './BrewRightPanel';
import ModeRosterPanel from '../components/ModeRosterPanel';
import PresetsPanel from '../components/PresetsPanel';
import SwarmForgeBody from './SwarmForgeBody';

// Orchestration center is runtime-only: Agents live in it (as the roster tab),
// and Modes config moves into the CONFIGURE overlay. Drop both here.
const SWF_RIGHT_TABS = RIGHT_TABS.filter(([id]) => id !== 'agents' && id !== 'modes');

/**
 * SwarmForge — the app's dashboard-first layout: an icon rail + Quick Start
 * launch panel, a tabbed Orchestration workspace, and a full-width Configure
 * overlay. Fed the app-wide layout prop bag (see useAppLayoutProps).
 */
export default function SwarmForgeLayout(props) {
  const {
    online, activeAgents, modes, activeMode,
    kvReadings, kvFetchFailed, hostMemory,
    responses, agentErrors, finalAnswer, loading, error, history, lastMeta,
    currentSession, backend, switchBackend,
    showHistory, showHelp, showConverter, showRagAdmin, showCachePanel,
    cacheStatus, useRag, flatPickAgent, excludedBreaker, stageOutputs,
    qualityPassTarget, onQualityPassTargetChange,
    warningsByMode, memoryPressure, theme, layout,
    pendingPrompt, selectedPrompt, selectedTemperature,
    onModeChange, onClearCache, onToggleHistory,
    onOpenConverter, onOpenRagAdmin, onOpenCachePanel, onOpenHelp,
    onCloseHelp, onCloseRagAdmin, onCloseCachePanel,
    onSetTheme, onSetLayout, onDeployed,
    onHistorySelect, onSubmit, onQualityPass, onPromptConsumed,
    onFollowUp, onClearSession, onSwitchSession,
    onSaveCode, onPickFlatAgent, onSendBestContinue, onUseRagChange,
    onExpandProgrammer,
  } = props;

  const {
    setDeployed, rightTab, setRightTab,
    showMonitor, setShowMonitor, showAgentsPopout, setShowAgentsPopout,
    leftPopout, setLeftPopout,
  } = useBrewlateLayout({ online, activeAgents, loading, lastMeta });

  // Full-width Configure overlay (Option A): the header CONFIGURE button opens
  // the real BrewConfigPanel edge-to-edge so the agent roster + Role Editor get
  // the room they need; SESSION returns to the 3-pane dashboard.
  const [showConfig, setShowConfig] = useState(false);

  // The Configure overlay behaves like a modal route: opening pushes a browser
  // history entry so the Back button (and the header SESSION button) closes it
  // and returns to the dashboard, instead of navigating away from the app.
  const openConfig = useCallback(() => {
    if (!window.history.state?.swfConfig) window.history.pushState({ swfConfig: true }, '');
    setShowConfig(true);
  }, []);
  const closeConfig = useCallback(() => {
    if (window.history.state?.swfConfig) window.history.back(); // → popstate closes it
    else setShowConfig(false);
  }, []);
  useEffect(() => {
    const onPop = () => setShowConfig(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Land on the dashboard once a launch completes.
  useEffect(() => {
    if (online && activeAgents.length > 0) setShowConfig(false);
  }, [online, activeAgents.length]);

  const handleDeployedInternal = useCallback(() => {
    setDeployed(true);
    setShowConfig(false);
    onDeployed?.();
  }, [setDeployed, onDeployed]);

  const { status, statusMsg, logTail, agentStatuses, deploy, reset } =
    useDeploy({ onDeployed: handleDeployedInternal });

  const brewConfig = useBrewConfig({ online, activeAgents, hostMemory, activeMode });
  const {
    roles, setRoles, models, roleModels, editingAgent, setEditingAgent,
    loadError, setLoadRetries, invalidateModelsCache,
  } = brewConfig;
  const rolesByName = useMemo(
    () => Object.fromEntries(roles.map(r => [r.name, r])),
    [roles],
  );

  const configExtras = {
    status, statusMsg, logTail, agentStatuses, deploy, reset,
    showAgentsPopout, setShowAgentsPopout, setLeftPopout,
    online, activeAgents, kvReadings, kvFetchFailed, excludedBreaker,
    cacheStatus, onClearCache, responses, agentErrors, lastMeta,
  };

  const right = {
    deployed: true, rightTab, onTabChange: setRightTab, tabs: SWF_RIGHT_TABS,
    preview: {
      rosterPct: brewConfig.rosterPct, serverLayout: brewConfig.serverLayout,
      configLines: brewConfig.configLines, engine: brewConfig.engine,
    },
    rolesByName,
    monitor: {
      showMonitor, setShowMonitor, online, kvReadings, kvFetchFailed,
      activeAgents, engine: brewConfig.engine, excludedBreaker,
      cacheStatus, onClearCache,
    },
    session: {
      history, currentSession, responses, finalAnswer, loading, error, pendingPrompt,
      lastMeta, stageOutputs, excludedBreaker, selectedPrompt, selectedTemperature,
      useRag, backend, online, activeAgents, activeMode, onSubmit, onFollowUp,
      onClearSession, onSwitchSession, onQualityPass, onPromptConsumed, onSaveCode,
      qualityPassTarget, onQualityPassTargetChange,
      onUseRagChange, switchBackend, onExpandProgrammer,
    },
    agents: {
      activeAgents, responses, agentErrors, loading, lastMeta, activeMode,
      flatPickAgent, onPickFlatAgent, onSaveCode, onSendBestContinue,
    },
    broadcast: {
      activeAgents, responses, agentErrors, loading, lastMeta, stageOutputs,
      activeMode, flatPickAgent, onPickFlatAgent, onSaveCode,
    },
    rag: { useRag, onUseRagChange, activeAgents, loading, online, lastMeta, onOpenRagAdmin },
    files: { sessionId: currentSession?.sessionId },
  };

  if (loadError) {
    return (
      <BrewConfigUnavailable
        onRetry={() => { invalidateModelsCache(); setLoadRetries(r => r + 1); }}
      />
    );
  }

  return (
    <div className="layout-swarmforge">
      <BrewHeader
        online={online} activeAgents={activeAgents} modes={modes} activeMode={activeMode}
        warningsByMode={warningsByMode} kvReadings={kvReadings} kvFetchFailed={kvFetchFailed}
        memoryPressure={memoryPressure} cacheStatus={cacheStatus} historyCount={history.length}
        deployed={!showConfig} theme={theme} layout={layout}
        showModeSelector={false}
        onModeChange={onModeChange} onClearCache={onClearCache} onToggleHistory={onToggleHistory}
        onOpenConverter={onOpenConverter} onOpenRagAdmin={onOpenRagAdmin}
        onOpenCachePanel={onOpenCachePanel} onOpenHelp={onOpenHelp}
        onSetTheme={onSetTheme} onSetLayout={onSetLayout}
        onShowConfigure={openConfig}
        onShowSession={closeConfig}
      />

      {showHistory && history.length > 0 && (
        <BrewHistoryDropdown history={history} onHistorySelect={onHistorySelect} />
      )}

      {showConfig ? (
        <div className="brew-body brew-body--full swf-config-overlay">
          <BrewConfigPanel
            {...brewConfig} {...configExtras}
            extraSections={<><ModeRosterPanel /><PresetsPanel /></>}
          />
        </div>
      ) : (
        <SwarmForgeBody
          brewConfig={brewConfig}
          configExtras={configExtras}
          right={right}
          actions={{
            onConfigure: openConfig,
            onToggleHistory,
            onOpenRagAdmin,
            onOpenHelp,
          }}
          activeAgents={activeAgents}
          responses={responses}
          agentErrors={agentErrors}
          loading={loading}
          lastMeta={lastMeta}
          activeMode={activeMode}
          flatPickAgent={flatPickAgent}
          onPickFlatAgent={onPickFlatAgent}
          onSaveCode={onSaveCode}
          online={online}
          rolesByName={rolesByName}
          modes={modes}
          onModeChange={onModeChange}
          warningsByMode={warningsByMode}
        />
      )}

      <BrewOverlays
        editingAgent={editingAgent} setEditingAgent={setEditingAgent} setRoles={setRoles}
        models={models} roleModels={roleModels}
        showConverter={showConverter} onOpenConverter={onOpenConverter}
        showHelp={showHelp} onCloseHelp={onCloseHelp}
        activeAgents={activeAgents}
        showRagAdmin={showRagAdmin} onCloseRagAdmin={onCloseRagAdmin}
        showCachePanel={showCachePanel} onCloseCachePanel={onCloseCachePanel}
        leftPopout={leftPopout} setLeftPopout={setLeftPopout}
      />
    </div>
  );
}
