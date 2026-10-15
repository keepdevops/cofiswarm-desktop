import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import './coordinator.css';
import { computeRiskEstimate } from '../../components/SwarmConfig.risk';
import { autotuneContexts, autofillContexts } from './coordinatorAutotune';
import CoordinatorHeader from './CoordinatorHeader';
import CoordinatorHelp from './CoordinatorHelp';
import PatternPicker from './PatternPicker';
import ConfigureAgents from './ConfigureAgents';
import Workspace from './Workspace';
import { setModeEdges } from '../../api/modesApi';
import { shutdownSwarm } from '../../api/configureApi';
import { useBrewConfig } from '../useBrewConfig';
import { useDeploy } from '../../components/SwarmConfig.deploy';
import { useCoordinatorWiring } from './useCoordinatorWiring';
import { useGraphPresets } from './useGraphPresets';
import { PATTERNS, PATTERN_TO_MODE, rolesToAgents } from './coordinatorData';
import { patternTopology, PATTERN_CAPTIONS } from './coordinatorTopology';

const STEPS = { PATTERN: 'pattern', CONFIGURE: 'configure', WORKSPACE: 'workspace' };

/**
 * CofiSwarm Coordinator — a three-step wizard wired to the live coordinator:
 *   1. Choose a coordination pattern (mapped to a real coordinator mode)
 *   2. Configure the agent roster (seeded from the live swarm config) + graph
 *   3. Launch the swarm and drive it from the live Workspace session
 *
 * Registered as the `coordinator` layout (activate with ?layout=coordinator);
 * consumes the app-wide prop bag (see useAppLayoutProps). Degrades to a
 * self-contained demo when the coordinator is offline.
 */
export default function CoordinatorLayout(props) {
  const {
    online, activeAgents = [], hostMemory, activeMode, onModeChange, onDeployed,
    kvReadings, kvHistory, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, onSubmit, onClearSession, onSwitchSession,
    theme, onSetTheme, showHelp, onOpenHelp, onCloseHelp,
  } = props;

  const [step, setStep] = useState(STEPS.PATTERN);
  const [pattern, setPattern] = useState(null);
  const [agents, setAgents] = useState(() => rolesToAgents(null));
  const [edges, setEdges] = useState([]);
  const [rounds, setRounds] = useState(2);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState(null);
  // Sticky across wizard steps: once a launch succeeds the Launch button stays
  // grayed (can't re-fire the swarm). Lives here — not in Workspace — so leaving
  // to Configure and back doesn't remount it away. Reset on a fresh launch/error.
  const [launched, setLaunched] = useState(false);
  // Hard-stop the swarm from the Workspace "Shutdown Agent Swarm" button. In
  // flight while the proxy reaps servers; ref guard coalesces a double-click into
  // a single POST without disabling the (always-clickable) button.
  const [shuttingDown, setShuttingDown] = useState(false);
  const [shutdownError, setShutdownError] = useState(null);
  const shuttingDownRef = useRef(false);
  const seededRef = useRef(false);
  const appliedPatternRef = useRef(null);

  // Lay out the roster into the selected pattern's relationship graph: set the
  // pattern edges and reposition nodes. Called when entering Configure for a
  // new pattern and by the graph's Reset action. Both setStates stay top-level
  // (the setAgents updater is pure — positions is captured, not recomputed).
  const applyTopology = useCallback((patternId, list = agents) => {
    const { edges: e, positions } = patternTopology(patternId, list);
    setEdges(e);
    setAgents((cur) => cur.map((a) => (positions[a.id] ? { ...a, ...positions[a.id] } : a)));
    appliedPatternRef.current = patternId;
  }, [agents]);

  const brewConfig = useBrewConfig({ online, activeAgents, hostMemory, activeMode });
  const { status: deployStatus, statusMsg, deploy, reset } =
    useDeploy({ onDeployed });

  // OOM gate computed from the EDITED wizard roster (not the static swarm-config),
  // so per-agent Context/ctx_cap edits actually move the block. Grouped by model
  // (no server_group), mirroring how the proxy folds llama agents onto one server.
  const wizardRisk = useMemo(() => {
    const roles = agents.map((a) => ({
      name: a.name, model: a.model, engine: a.backend,
      context: a.context, ctx_cap: a.ctx_cap, flash_attn: a.flash_attn,
    }));
    const selected = new Set(agents.map((a) => a.name));
    const roleModels = Object.fromEntries(
      agents.filter((a) => a.model).map((a) => [a.name, a.model]));
    return computeRiskEstimate(
      roles, selected, roleModels, brewConfig.models, hostMemory, activeMode, activeAgents);
  }, [agents, brewConfig.models, hostMemory, activeMode, activeAgents]);

  const { launch } = useCoordinatorWiring({
    brewConfig, deploy, onModeChange, riskEstimate: wizardRisk,
  });

  // Named execution-graph presets: per-pattern auto-restore + Save/Save As/Load.
  const graphPresets = useGraphPresets({ online, setAgents, setEdges, setRounds });
  // Wiping the drawn graph un-loads the named preset it came from. Without this
  // the ◆ badge keeps claiming a preset whose edges are gone, and 💾 Save (which
  // saves IN PLACE while a name is loaded) silently overwrites it with the reset
  // topology. Stable useState setter, so callbacks that depend on it keep their
  // identity.
  const { setLoadedName } = graphPresets;

  // Does the LOADED named graph override the coordinator's defaults at launch?
  // Off by default and session-local (never persisted with the preset): loading a
  // graph draws it into the wizard, but the coordinator keeps running the
  // pattern's base mode with its stored edges untouched until this is switched on
  // explicitly. Cleared alongside loadedName — an unloaded preset can't override.
  const [overrideMode, setOverrideMode] = useState(false);
  const clearLoadedGraph = useCallback(() => {
    setLoadedName(null);
    setOverrideMode(false);
  }, [setLoadedName]);

  // Auto-tune plan: lowered per-agent contexts that fit the roster under budget.
  // Same inputs/deps as wizardRisk so the advisor panel stays in sync with the
  // gate; applying it writes the tuned contexts back and wizardRisk recomputes.
  const autotune = useMemo(() => autotuneContexts({
    agents, models: brewConfig.models, hostMemory, activeMode, deployedAgents: activeAgents,
  }), [agents, brewConfig.models, hostMemory, activeMode, activeAgents]);

  const applyAutotune = useCallback(() => {
    const tuned = autotune?.tuned || {};
    setAgents((list) => list.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a)));
  }, [autotune]);

  // Auto-fill: when the roster's MEMBERSHIP changes (an agent added/removed), the
  // freed KV headroom is handed back by raising every survivor's per-agent
  // context to min(ctx_cap/slots, budget). Keyed on the sorted name set — NOT on
  // context values — so a user's manual context edit is never clobbered, and the
  // idempotent solver converges in one pass (re-running a filled roster is a
  // no-op). Down-tune (autotune) still owns the over-budget case; fill only runs
  // when there is headroom, so the two never fight.
  const rosterKey = useMemo(
    () => agents.map((a) => a.name).sort().join('|'), [agents]);
  const lastFilledRef = useRef(null);
  useEffect(() => {
    if (lastFilledRef.current === rosterKey) return;
    lastFilledRef.current = rosterKey;
    const { tuned } = autofillContexts({
      agents, models: brewConfig.models, hostMemory, activeMode, deployedAgents: activeAgents,
    });
    if (tuned && Object.keys(tuned).length > 0) {
      setAgents((list) => list.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rosterKey, brewConfig.models, hostMemory, activeMode, activeAgents]);

  // Sticky Auto-tune table: retain the last non-empty tune plan so the table
  // stays up after applying (which drops risk to LOW and would otherwise unmount
  // the whole advisor). Cleared when the roster is restored to defaults.
  const [tunedPlan, setTunedPlan] = useState(null);
  useEffect(() => {
    if (autotune && (autotune.perGroupChanges || []).length > 0) setTunedPlan(autotune);
  }, [autotune]);

  // Seed the roster from the live swarm roles once they load (exactly once). If
  // a pattern was already applied (user picked it before roles arrived), relay
  // the topology onto the live roster so its relationships aren't lost.
  useEffect(() => {
    if (seededRef.current) return;
    if (brewConfig.roles && brewConfig.roles.length > 0) {
      const seeded = rolesToAgents(brewConfig.roles, brewConfig.roleModels);
      setAgents(seeded);
      seededRef.current = true;
      if (pattern && appliedPatternRef.current === pattern) applyTopology(pattern, seeded);
    }
  }, [brewConfig.roles, brewConfig.roleModels, pattern, applyTopology]);

  // A cyclic graph runs as bounded iteration on the coordinator, so surface the
  // rounds control only when the drawn edges actually contain a feedback loop
  // (DFS back-edge over node ids). Robust to hand-drawn cycles in any pattern.
  const graphHasCycle = useMemo(() => {
    const succ = {};
    edges.forEach((e) => { (succ[e.from] = succ[e.from] || []).push(e.to); });
    const color = {}; // 1 = on stack, 2 = done
    let cyclic = false;
    const dfs = (u) => {
      color[u] = 1;
      for (const v of (succ[u] || [])) {
        if (color[v] === 1) { cyclic = true; return; }
        if (!color[v]) { dfs(v); if (cyclic) return; }
      }
      color[u] = 2;
    };
    const nodes = new Set();
    edges.forEach((e) => { nodes.add(e.from); nodes.add(e.to); });
    nodes.forEach((n) => { if (!color[n] && !cyclic) dfs(n); });
    return cyclic;
  }, [edges]);

  const patternName = PATTERNS.find((p) => p.id === pattern)?.name ?? 'Orchestrator';
  // Pass the full scanned catalogue ({ name, path, backend }) — not just names —
  // so the wizard sends absolute model paths + the matching backend at launch.
  // Bare names fail MLX/llama validation (must be an absolute local path).
  const modelCatalog = (brewConfig.models || []).filter((m) => m && (m.path || m.name));

  // Full reset: rebuild the default roster (live swarm roles, or the built-in
  // demo roster when offline) and re-apply the pattern's relationships,
  // discarding every roster + graph edit. Distinct from Reset-to-Pattern, which
  // only re-lays edges over the current roster.
  const restoreDefaults = useCallback(() => {
    const roster = rolesToAgents(brewConfig.roles, brewConfig.roleModels);
    clearLoadedGraph();
    setAgents(roster);
    applyTopology(pattern, roster);
    setTunedPlan(null); // drop the sticky Auto-tune table — roster is back to defaults
  }, [brewConfig.roles, brewConfig.roleModels, applyTopology, pattern, clearLoadedGraph]);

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
    return graphPresets.saveAs(target, payloadFor(target));
  }, [graphPresets, payloadFor]);

  // Loading a graph never carries the previous selection's override with it —
  // each newly loaded preset starts inert until explicitly switched on.
  const loadGraph = useCallback((name) => {
    setOverrideMode(false);
    return graphPresets.load(name, agents, brewConfig.roles);
  }, [graphPresets, agents, brewConfig.roles]);

  // The coordinator mode this launch will actually run: the pattern's base mode,
  // or the loaded graph's own mode when the override is on. Surfaced on Configure
  // so the choice is visible BEFORE leaving for the Workspace Prompt.
  const baseMode = PATTERN_TO_MODE[pattern] || pattern || '';
  const overrideActive = Boolean(graphPresets.loadedName) && overrideMode;
  const effectiveMode = overrideActive ? graphPresets.loadedName : baseMode;

  // Entering Configure lays out the pattern's relationships — but only when the
  // pattern changed since the last apply, so returning to an already-configured
  // graph preserves any edges the user drew or deleted.
  const goConfigure = useCallback(async () => {
    if (!pattern) return;
    if (appliedPatternRef.current !== pattern) {
      clearLoadedGraph();    // new pattern → the loaded preset's graph is gone
      applyTopology(pattern);
      // Rehydrate the per-pattern auto-saved graph (added nodes + positions +
      // edges) over the default topology, and refresh the saved-graph picker.
      await graphPresets.restore(pattern, agents, brewConfig.roles);
    }
    graphPresets.refresh();
    setStep(STEPS.CONFIGURE);
  }, [pattern, applyTopology, graphPresets, agents, brewConfig.roles, clearLoadedGraph]);

  const handleLaunch = useCallback(async () => {
    setLaunching(true);
    setLaunchError(null);
    setLaunched(false);
    try {
      const result = await launch(pattern, agents);
      // Only advance to the Workspace on success. On failure, stay on Configure
      // with the error visible so the user can fix it and retry — the button
      // re-enables (setLaunching(false) below). This replaces the old finally
      // that advanced + reset() unconditionally, discarding the error state.
      if (result?.error) {
        setLaunchError(result.error.message || 'Launch failed. Check the CONFIGURE logs.');
        return;
      }
      // Persist the drawn graph so it survives a reload and the coordinator runs
      // it. Two writes, both best-effort (a failed persist must not fail an
      // otherwise-successful launch):
      //   1. edges + rounds → the resolved backend MODE, where the graph executor
      //      reads them for the now-active mode (this endpoint is gated to the 4
      //      real modes, so it must use the mode name, not the pattern id).
      //   2. the full graph snapshot (nodes + positions + edges + rounds) → the
      //      ungated per-pattern preset, so added nodes rehydrate on return.
      //
      // Write 1 is SKIPPED when a named graph is loaded with the override off:
      // that combination means "leave the coordinator's defaults alone", and this
      // write would otherwise stamp the loaded graph's edges onto the shared base
      // mode. With no preset loaded the drawn graph IS the intent, so it persists
      // as before. Write 2 is the wizard's own store — always safe.
      if (online) {
        const roundsOpt = graphHasCycle ? { rounds } : {};
        const touchesDefaults = !graphPresets.loadedName || overrideMode;
        if (touchesDefaults) {
          const nameById = Object.fromEntries(agents.map((a) => [a.id, a.name]));
          const wire = edges
            .map((e) => ({ from: nameById[e.from], to: nameById[e.to] }))
            .filter((e) => e.from && e.to);
          try {
            await setModeEdges(baseMode, wire, roundsOpt);
          } catch (err) {
            console.error('CoordinatorLayout: persist mode edges failed:', err);
          }
        }
        await graphPresets.autosave(
          pattern, graphPresets.payload(pattern, agents, edges, rounds, graphHasCycle));

        // Phase 4: when a named graph is loaded AND the user switched the override
        // on, run it as its OWN coordinator mode — re-save the preset (registers/
        // refreshes the custom mode + its edges), then activate that mode so the
        // coordinator executes this exact graph instead of the shared base mode.
        // Best-effort. Override off → the pattern's base mode (already set by
        // launch()) stands.
        if (overrideActive) {
          try {
            await graphPresets.saveAs(
              graphPresets.loadedName, payloadFor(graphPresets.loadedName));
            await onModeChange?.(graphPresets.loadedName);
          } catch (err) {
            console.error('CoordinatorLayout: activate custom graph mode failed:', err);
          }
        }
      }
      reset();
      // Latch the button ONLY when a deploy actually reached the proxy.
      // launch() also returns success-with-no-deploy — the offline/demo path (no
      // roles in swarm-config) and a risk-gate confirm the user cancelled both
      // come back as { deployed:false, error:null }. Graying the button on those
      // is a silent failure: nothing was started, yet the only control that
      // could start it is dead for the rest of the session.
      if (!result?.deployed) {
        console.error('CoordinatorLayout: launch completed without deploying — ' +
          'no roles in swarm-config, or the risk gate was declined.');
        return;
      }
      setLaunched(true);       // launch succeeded → keep the Launch button grayed
      onClearSession?.();      // start every launch on a fresh coordinator session
      // No navigation here: launching runs from the Workspace page's "Launch
      // Agent Swarm" button, so we stay put. The ↻ LIVE badge + deploy status on
      // that page surface the result. Reaching the Workspace is a separate manual
      // step ("Workspace Prompt →" on Configure).
    } catch (err) {
      console.error('CoordinatorLayout: launch failed:', err);
      setLaunchError(err.message || 'Launch failed unexpectedly.');
    } finally {
      setLaunching(false);
    }
  }, [launch, pattern, agents, edges, online, rounds, graphHasCycle, reset, graphPresets,
      onModeChange, onClearSession, baseMode, overrideMode, overrideActive, payloadFor]);

  // Hard-stop the running swarm. Reaps every inference server + the coordinator
  // via the proxy, then re-enables Launch (setLaunched(false)) and drops the live
  // session — the coordinator is gone. Stays on the Workspace page (no nav). The
  // ↻ LIVE badge flips to ○ OFFLINE on the next online poll. No confirm by design
  // (the button is meant to be clickable at any time).
  const handleShutdown = useCallback(async () => {
    if (shuttingDownRef.current) return;   // coalesce a double-click
    shuttingDownRef.current = true;
    setShuttingDown(true);
    setShutdownError(null);
    try {
      await shutdownSwarm();
    } catch (err) {
      console.error('CoordinatorLayout: shutdown failed:', err);
      setShutdownError(err.message || 'Shutdown failed unexpectedly.');
    } finally {
      // Re-enable Launch UNCONDITIONALLY — outside the try, so a failed (or
      // only partly-successful) reap can't strand the user. `launched` is a
      // UI latch meaning "a launch is standing", not a claim about the
      // backend: once Shutdown is pressed that latch must drop, or the Launch
      // button stays grayed for the rest of the session with no way back
      // short of a page reload. A real reap failure still shows inline via
      // shutdownError, and re-launching a swarm that never died is safe
      // (/api/configure respawns idempotently).
      setLaunched(false);
      onClearSession?.();      // coordinator is gone → drop the live session
      shuttingDownRef.current = false;
      setShuttingDown(false);
    }
  }, [onClearSession]);

  return (
    <div className="layout-coordinator">
      <CoordinatorHeader
        theme={theme}
        onSetTheme={onSetTheme}
        onOpenHelp={onOpenHelp}
      />
      <CoordinatorHelp open={!!showHelp} onClose={onCloseHelp} />

      {step === STEPS.PATTERN && (
        <PatternPicker selected={pattern} onSelect={setPattern} onNext={goConfigure} />
      )}

      {step === STEPS.CONFIGURE && (
        <ConfigureAgents
          patternName={patternName}
          agents={agents} edges={edges}
          setAgents={setAgents} setEdges={setEdges}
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
          onResetGraph={() => { clearLoadedGraph(); applyTopology(pattern); }}
          onRestoreDefaults={restoreDefaults}
          showRounds={graphHasCycle}
          rounds={rounds}
          onRoundsChange={setRounds}
          savedGraphs={graphPresets.presets}
          loadedGraphName={graphPresets.loadedName}
          onSaveGraph={saveGraphAs}
          onLoadGraph={loadGraph}
          overrideMode={overrideMode}
          onToggleOverride={setOverrideMode}
          baseMode={baseMode}
          effectiveMode={effectiveMode}
          onBack={() => setStep(STEPS.PATTERN)}
          onLaunch={() => setStep(STEPS.WORKSPACE)}
        />
      )}

      {step === STEPS.WORKSPACE && (
        <Workspace
          patternName={patternName}
          activeMode={activeMode}
          agents={agents}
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
          onClearSession={onClearSession}
          onSwitchSession={onSwitchSession}
          onConfigure={() => setStep(STEPS.CONFIGURE)}
          onLaunch={handleLaunch}
          launched={launched}
          launching={launching}
          deployStatus={deployStatus}
          deployMsg={statusMsg}
          launchError={launchError}
          onShutdown={handleShutdown}
          shuttingDown={shuttingDown}
          shutdownError={shutdownError}
        />
      )}
    </div>
  );
}
