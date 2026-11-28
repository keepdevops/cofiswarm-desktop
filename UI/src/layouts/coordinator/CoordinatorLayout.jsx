import React, { useState, useCallback, useEffect, useMemo } from 'react';
import './coordinator.css';
import { useAutotune } from './useAutotune';
import { useConfigurePreview } from './useConfigurePreview';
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
import { graphSavePayload } from './coordinatorRouting';
import { PATTERN_CAPTIONS, graphHasCycle as hasCycle } from './coordinatorTopology';
import { useLiveRoster } from './useLiveRoster';
import { useSwarmLaunch } from './useSwarmLaunch';
import { useStopThenClear } from './useStopThenClear';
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
    online, onlineKnown = true, activeAgents = [], activeMode, modes = [], onModeChange, onDeployed,
    kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, onSubmit, onStop, onRefreshHistory, onRunOutcome, onClearSession, onSwitchSession,
    theme, onSetTheme, showHelp, onOpenHelp, onCloseHelp,
  } = props;

  const [step, setStep] = useState(STEPS.CONFIGURE);
  const [pattern, setPattern] = useState('orchestrator');
  const [rounds, setRounds] = useState(2);
  const [runAll, setRunAll] = useState(false);  // Router pattern: run every candidate, not the picked ones
  // The named graph created this visit: opening that mode starts a clear prompt.
  const [createdGraph, setCreatedGraph] = useState(null);

  const { stopRun, stopThenClear, runStoppedRef } = useStopThenClear({ loading, onStop, onClearSession });

  const brewConfig = useBrewConfig();
  const {
    agents, setAgents, editAgents, edges, setEdges, editEdges, rosterReady,
    applyTopology, appliedPatternRef, bumpGraphEpoch, graphEpochNow,
    pendingEdits, discardEdits, markSaved, baseAgents,
  } = useLiveRoster({
    online, onlineKnown, pattern,
    roles: brewConfig.roles, roleModels: brewConfig.roleModels,
    configLoaded: brewConfig.configLoaded, loadError: brewConfig.loadError,
  });
  // A stable callback to depend on; the brewConfig bag changes on every load.
  const { reloadConfig } = brewConfig;
  const { status: deployStatus, statusMsg, deploy, reset } =
    useDeploy({ onDeployed });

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
  const { setLoadedName, setLoadedRouting, refresh: refreshGraphs } = graphPresets;

  const clearLoadedGraph = useCallback(() => {
    setLoadedName(null);
    setLoadedRouting(null);
  }, [setLoadedName, setLoadedRouting]);

  // One plan for the panels and for auto-tune. Children render this instead of
  // asking again. Auto-tune proposes the proxy's contexts, not a local estimate.
  const planState = useConfigurePreview(agents, online);
  const {
    autotune, applyAutotune, tunedPlan, clearTunedPlan,
    editProposal, dropProposal, appendProposal,
  } = useAutotune({
    agents, setAgents, models: brewConfig.models, budget: planState.budget,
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

  const payloadFor = useCallback((target) => graphSavePayload({
    target, loadedName: graphPresets.loadedName, pattern, agents, edges, runAll,
    cyclic: graphHasCycle, loadedRouting: graphPresets.loadedRouting,
    base: graphPresets.payload(pattern, agents, edges, rounds, graphHasCycle),
    loadedBase: graphPresets.loadedBase,
  }), [graphPresets, pattern, agents, edges, rounds, graphHasCycle, runAll]);

  const saveGraphAs = useCallback((name) => {
    const target = name || graphPresets.loadedName;
    if (!target) return Promise.resolve(false);
    const creating = isNewNamedGraph(name, {
      loadedName: graphPresets.loadedName, presets: graphPresets.presets,
    });
    return graphPresets.saveAs(target, payloadFor(target)).then((ok) => {
      if (ok && creating) {
        try { stopThenClear(); }
        catch (err) {
          console.error('CoordinatorLayout: clearing the prompt for a new graph failed:', err);
        }
        setCreatedGraph(target);
      }
      return ok;
    });
  }, [graphPresets, payloadFor, stopThenClear]);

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

  // What Launch will run (a built-in mode for an edge-less canvas, else a graph mode), as the Configure label shows.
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
    setRunAll(false);
    const epoch = bumpGraphEpoch();
    clearLoadedGraph();
    applyTopology(id);
    const route = await graphPresets.restore(id, agents, () => graphEpochNow() === epoch);
    if (route === 'all' && graphEpochNow() === epoch) setRunAll(true);
  }, [clearLoadedGraph, applyTopology, graphPresets, agents,
    bumpGraphEpoch, graphEpochNow, appliedPatternRef]);

  useEffect(() => {
    if (online) refreshGraphs();
  }, [online, refreshGraphs]);

  useEffect(() => {
    if (pattern) return;
    setRunAll(graphPresets.loadedRouting?.route === 'all');
  }, [pattern, graphPresets.loadedRouting]);

  const {
    launching, launchError, launched, shuttingDown, shutdownError,
    handleLaunch, handleShutdown,
  } = useSwarmLaunch({
    launch, reset, pattern, agents, edges, rounds, graphHasCycle,
    graphPresets, payloadFor, onModeChange, stopRun, stopThenClear, onSaved: markSaved,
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
          autotune={autotune} online={online} planState={planState}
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
          showRouting={pattern === 'router' || (!pattern && !!graphPresets.loadedRouting?.route)}
          routingBlocked={graphHasCycle} runAll={runAll} onRunAllChange={setRunAll}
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
          responses={responses}
          finalAnswer={finalAnswer}
          loading={loading}
          error={error}
          currentSession={currentSession}
          lastMeta={lastMeta}
          stageOutputs={stageOutputs}
          history={history}
          onSubmit={onSubmit}
          onStop={onStop} runStoppedRef={runStoppedRef} onRefreshHistory={onRefreshHistory} onRunOutcome={onRunOutcome}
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
          mapReady={planState.budget?.host_known === true}
          onEditProposal={editProposal}
          onDropProposal={dropProposal}
          onAppendProposal={appendProposal}
          onApplyAutotune={applyAutotune}
          createdGraph={createdGraph}
          planState={planState}
        />
      )}
    </div>
  );
}
