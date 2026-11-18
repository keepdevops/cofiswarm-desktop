import React, { useState, useCallback, useEffect, useMemo } from 'react';
import './coordinator.css';
import { useAutotune } from './useAutotune';
import { memoryMapReady } from './coordinatorAutotuneGate';
import CoordinatorHeader from './CoordinatorHeader';
import CoordinatorHelp from './CoordinatorHelp';
import ConfigureAgents from './ConfigureAgents';
import Workspace from './Workspace';
import { useBrewConfig } from '../useBrewConfig';
import { useDeploy } from '../../components/SwarmConfig.deploy';
import { useCoordinatorWiring } from './useCoordinatorWiring';
import { useGraphPresets } from './useGraphPresets';
import { PATTERNS, rolesToAgents } from './coordinatorData';
import { isNewNamedGraph, launchTarget } from './coordinatorLaunchTarget';
import { PATTERN_CAPTIONS, graphHasCycle as hasCycle } from './coordinatorTopology';
import { useLiveRoster } from './useLiveRoster';
import { useSwarmLaunch } from './useSwarmLaunch';
import { useWizardRisk } from './useWizardRisk';
import RosterStatus from './RosterStatus';

const STEPS = { CONFIGURE: 'configure', WORKSPACE: 'workspace' };

/**
 * CofiSwarm Coordinator — one canvas, then the live workspace:
 *   1. Pick a pattern template; its message pathways draw on the execution graph
 *   2. Launch the swarm and drive it from the Workspace, with the same pathways live
 *
 * Registered as the `coordinator` layout (activate with ?layout=coordinator);
 * consumes the app-wide prop bag (see useAppLayoutProps). Offline, the roster
 * is empty and Configure says so; there is no stand-in demo roster.
 */
export default function CoordinatorLayout(props) {
  const {
    online, onlineKnown = true, activeAgents = [], hostMemory, activeMode, modes = [], onModeChange, onDeployed,
    kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, onSubmit, onStop, onRefreshHistory, onClearSession, onSwitchSession,
    theme, onSetTheme, showHelp, onOpenHelp, onCloseHelp,
  } = props;

  const [step, setStep] = useState(STEPS.CONFIGURE);
  const [pattern, setPattern] = useState('orchestrator');
  const [rounds, setRounds] = useState(2);
  // The named graph created this visit: opening that mode starts a clear prompt.
  const [createdGraph, setCreatedGraph] = useState(null);

  const brewConfig = useBrewConfig({ activeAgents, hostMemory, activeMode });
  const {
    agents, setAgents, editAgents, edges, setEdges, editEdges, rosterReady,
    applyTopology, appliedPatternRef, bumpGraphEpoch, graphEpochNow,
    pendingEdits, discardEdits, markSaved, fillAgents, baseAgents,
  } = useLiveRoster({
    online, onlineKnown, pattern,
    roles: brewConfig.roles, roleModels: brewConfig.roleModels,
    configLoaded: brewConfig.configLoaded, loadError: brewConfig.loadError,
  });
  // A stable callback to depend on; the brewConfig bag changes on every load.
  const { reloadConfig } = brewConfig;
  const { status: deployStatus, statusMsg, deploy, reset } =
    useDeploy({ onDeployed });

  const wizardRisk = useWizardRisk({
    agents, models: brewConfig.models, hostMemory, activeMode, activeAgents,
  });

  const { launch } = useCoordinatorWiring({
    brewConfig, deploy, onModeChange,
  });

  // Named execution-graph presets: per-pattern auto-restore + Save/Save As/Load.
  const graphPresets = useGraphPresets({ online, setAgents, setEdges, setRounds });
  // Wiping the drawn graph un-loads the named preset it came from. Without this
  // the ◆ badge keeps claiming a preset whose edges are gone, and 💾 Save (which
  // saves IN PLACE while a name is loaded) silently overwrites it with the reset
  // topology. Stable useState setter, so callbacks that depend on it keep their
  // identity.
  const { setLoadedName, refresh: refreshGraphs } = graphPresets;

  const clearLoadedGraph = useCallback(() => {
    setLoadedName(null);
  }, [setLoadedName]);

  // Auto-tune: the live plan, the apply, the sticky (and self-invalidating)
  // result table, and the upward auto-fill all live in useAutotune. Its inputs
  // mirror wizardRisk exactly so the advisor and its tune agree. (The launch
  // gate is the proxy plan, not this estimate.)
  const {
    autotune, applyAutotune, tunedPlan, clearTunedPlan,
    editProposal, dropProposal, appendProposal,
  } = useAutotune({
    agents, setAgents, fillAgents, models: brewConfig.models,
    hostMemory, activeMode, deployedAgents: activeAgents,
  });

  // Rounds control only when the drawn edges contain a feedback loop.
  const graphHasCycle = useMemo(() => hasCycle(edges), [edges]);

  const patternName = graphPresets.loadedName
    || PATTERNS.find((p) => p.id === pattern)?.name
    || 'Custom';
  // Catalogue entries include path + backend. Configure also accepts a bare
  // catalogue name in JSON; the proxy resolves it against this same scan.
  const modelCatalog = (brewConfig.models || []).filter((m) => m && (m.path || m.name));

  // Full reset: back to the loaded or last launched roster and the pattern's
  // edges. Reset-to-Pattern only re-lays edges over the current roster.
  const restoreDefaults = useCallback(() => {
    bumpGraphEpoch();
    const roster = baseAgents.length ? baseAgents : rolesToAgents(brewConfig.roles, brewConfig.roleModels);
    clearLoadedGraph();
    setAgents(roster);
    if (pattern) applyTopology(pattern, roster);
    else setEdges([]);
    clearTunedPlan(); // drop the sticky Auto-tune table — roster is back to defaults
  }, [baseAgents, brewConfig.roles, brewConfig.roleModels, applyTopology, pattern, clearLoadedGraph,
    clearTunedPlan, bumpGraphEpoch, setAgents, setEdges]);

  // Save the current graph as a named preset (Save As with an explicit name, or
  // Save-in-place under the loaded preset when name is omitted). Returns the
  // save promise so the toolbar can reflect success/failure.
  // Payload for `target`. Saving IN PLACE over a loaded preset keeps that
  // preset's original base_mode: custom_modes::apply only honours base_mode at
  // FIRST registration, so rewriting it to whatever pattern card happens to be
  // selected drifts the stored value away from the mode the graph was built for.
  // Save As under a new name takes the current pattern's mode.
  const payloadFor = useCallback((target) => {
    const p = graphPresets.payload(pattern, agents, edges, rounds, graphHasCycle);
    return (target === graphPresets.loadedName && graphPresets.loadedBase)
      ? { ...p, base_mode: graphPresets.loadedBase }
      : p;
  }, [graphPresets, pattern, agents, edges, rounds, graphHasCycle]);

  const saveGraphAs = useCallback((name) => {
    const target = name || graphPresets.loadedName;
    if (!target) return Promise.resolve(false);
    const creating = isNewNamedGraph(name, {
      loadedName: graphPresets.loadedName, presets: graphPresets.presets,
    });
    return graphPresets.saveAs(target, payloadFor(target)).then((ok) => {
      if (ok && creating) {
        try { onClearSession?.(); }
        catch (err) {
          console.error('CoordinatorLayout: clearing the prompt for a new graph failed:', err);
        }
        setCreatedGraph(target);
      }
      return ok;
    });
  }, [graphPresets, payloadFor, onClearSession]);

  // A loaded preset replaces the canvas. Chips unselect so they don't claim a
  // topology the saved graph didn't come from. Launch runs this graph as its
  // own mode — there is no separate override switch.
  const loadGraph = useCallback((name) => {
    bumpGraphEpoch();
    setPattern(null);
    appliedPatternRef.current = null;
    return graphPresets.load(name, agents, brewConfig.roles);
  }, [graphPresets, agents, brewConfig.roles, bumpGraphEpoch, appliedPatternRef]);

  const deleteGraph = useCallback((name) => {
    if (!name) return Promise.resolve(false);
    return graphPresets.remove(name);
  }, [graphPresets]);

  // Built-in mode for an edge-less canvas; a graph mode otherwise.
  // What Launch will run — the same answer the Configure label shows.
  const target = launchTarget({
    namedGraph: graphPresets.loadedName, pattern,
    edgeCount: edges.length, loadedBase: graphPresets.loadedBase,
  });

  // Picking a template draws that pattern's pathways over the current roster.
  // The same template again leaves hand-drawn edges alone. A different template
  // replaces them, then rehydrates that pattern's auto-saved graph if one exists.
  const selectPattern = useCallback(async (id) => {
    if (!id) return;
    setPattern(id);
    if (appliedPatternRef.current === id) return;
    const epoch = bumpGraphEpoch();
    clearLoadedGraph();
    applyTopology(id);
    await graphPresets.restore(id, agents,
      () => graphEpochNow() === epoch);
  }, [clearLoadedGraph, applyTopology, graphPresets, agents,
    bumpGraphEpoch, graphEpochNow, appliedPatternRef]);

  useEffect(() => {
    if (online) refreshGraphs();
  }, [online, refreshGraphs]);

  const {
    launching, launchError, launched, shuttingDown, shutdownError,
    handleLaunch, handleShutdown,
  } = useSwarmLaunch({
    launch, reset, pattern, agents, edges, rounds, graphHasCycle,
    graphPresets, payloadFor, onModeChange, onClearSession, onSaved: markSaved,
  });

  return (
    <div className="layout-coordinator">
      <CoordinatorHeader
        theme={theme}
        onSetTheme={onSetTheme}
        onOpenHelp={onOpenHelp}
      />
      <CoordinatorHelp open={!!showHelp} onClose={onCloseHelp} />

      {step === STEPS.CONFIGURE && (
        <RosterStatus rosterReady={rosterReady} loadError={brewConfig.loadError}
          agentCount={agents.length} online={online} />
      )}
      {step === STEPS.CONFIGURE && rosterReady && (
        <ConfigureAgents
          patternName={patternName}
          patternId={pattern}
          onSelectPattern={selectPattern}
          agents={agents} edges={edges}
          setAgents={editAgents} setEdges={editEdges}
          models={modelCatalog}
          launching={launching}
          deployStatus={deployStatus}
          deployMsg={statusMsg}
          launchError={launchError}
          caption={PATTERN_CAPTIONS[pattern] || ''}
          risk={wizardRisk}
          autotune={autotune}
          tunedPlan={tunedPlan}
          onAutotune={applyAutotune}
          kvReadings={kvReadings}
          onResetGraph={() => {
            if (!pattern) return;
            bumpGraphEpoch();
            clearLoadedGraph();
            applyTopology(pattern);
          }}
          onRestoreDefaults={restoreDefaults}
          pendingEdits={pendingEdits} onDiscardEdits={discardEdits}
          onReloadModels={() => reloadConfig(true)}
          showRounds={graphHasCycle}
          rounds={rounds}
          onRoundsChange={setRounds}
          savedGraphs={graphPresets.presets}
          presetsFetched={!online || graphPresets.presetsFetched}
          loadedGraphName={graphPresets.loadedName}
          onSaveGraph={saveGraphAs}
          onLoadGraph={loadGraph}
          onDeleteGraph={deleteGraph}
          launchTarget={target}
          onLaunch={() => setStep(STEPS.WORKSPACE)}
        />
      )}

      {step === STEPS.WORKSPACE && (
        <Workspace
          patternName={patternName}
          activeMode={activeMode}
          onModeChange={onModeChange}
          modes={modes}
          agents={agents}
          edges={edges}
          caption={PATTERN_CAPTIONS[pattern] || ''}
          online={online}
          activeAgents={activeAgents}
          kvReadings={kvReadings}
          kvHistory={kvHistory}
          risk={wizardRisk}
          responses={responses}
          finalAnswer={finalAnswer}
          loading={loading}
          error={error}
          currentSession={currentSession}
          lastMeta={lastMeta}
          stageOutputs={stageOutputs}
          history={history}
          onSubmit={onSubmit}
          onStop={onStop} onRefreshHistory={onRefreshHistory}
          onClearSession={onClearSession}
          onSwitchSession={onSwitchSession}
          onConfigure={() => setStep(STEPS.CONFIGURE)}
          pendingEdits={pendingEdits} onDiscardEdits={discardEdits}
          onLaunch={handleLaunch}
          launched={launched}
          launching={launching}
          deployStatus={deployStatus}
          deployMsg={statusMsg}
          launchError={launchError}
          onShutdown={handleShutdown}
          shuttingDown={shuttingDown}
          shutdownError={shutdownError}
          autotunePlan={autotune}
          models={modelCatalog}
          mapReady={memoryMapReady(hostMemory)}
          onEditProposal={editProposal}
          onDropProposal={dropProposal}
          onAppendProposal={appendProposal}
          onApplyAutotune={applyAutotune}
          createdGraph={createdGraph}
        />
      )}
    </div>
  );
}
