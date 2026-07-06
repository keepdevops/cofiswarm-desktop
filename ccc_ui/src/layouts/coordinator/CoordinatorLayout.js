import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import './coordinator.css';
import { computeRiskEstimate } from '../../components/SwarmConfig.risk';
import { autotuneContexts } from './coordinatorAutotune';
import CoordinatorHeader from './CoordinatorHeader';
import PatternPicker from './PatternPicker';
import ConfigureAgents from './ConfigureAgents';
import Workspace from './Workspace';
import { fetchModeAgents, setModeEdges } from '../../api/modesApi';
import { useBrewConfig } from '../useBrewConfig';
import { useDeploy } from '../../components/SwarmConfig.deploy';
import { useCoordinatorWiring } from './useCoordinatorWiring';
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
    kvReadings, responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, history, onSubmit, onClearSession, onSwitchSession,
    theme, onSetTheme,
  } = props;

  const [step, setStep] = useState(STEPS.PATTERN);
  const [pattern, setPattern] = useState(null);
  const [agents, setAgents] = useState(() => rolesToAgents(null));
  const [edges, setEdges] = useState([]);
  const [rounds, setRounds] = useState(2);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState(null);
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
      context: a.context, ctx_cap: a.ctx_cap,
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
    setAgents(roster);
    applyTopology(pattern, roster);
  }, [brewConfig.roles, brewConfig.roleModels, applyTopology, pattern]);

  // Entering Configure lays out the pattern's relationships — but only when the
  // pattern changed since the last apply, so returning to an already-configured
  // graph preserves any edges the user drew or deleted.
  // Restore a previously-saved execution graph for this pattern from the
  // coordinator, overriding the freshly-laid default edges. Edges persist per
  // pattern id (the wizard's taxonomy is finer than the 4 backend modes) as
  // {from,to} agent names; map them back to node ids and drop any that no
  // longer resolve against the current roster. Offline/demo: skip (nothing to
  // read). Best-effort — a fetch failure just leaves the default topology.
  const restoreSavedEdges = useCallback(async (patternId, roster) => {
    if (!online) return;
    try {
      const data = await fetchModeAgents(patternId);
      const saved = Array.isArray(data.edges) ? data.edges : [];
      if (saved.length === 0) return;
      const idByName = Object.fromEntries(roster.map((a) => [a.name, a.id]));
      const restored = saved
        .map((e) => ({ from: idByName[e.from], to: idByName[e.to] }))
        .filter((e) => e.from && e.to)
        .map((e) => ({ id: `t:${e.from}->${e.to}`, from: e.from, to: e.to }));
      if (restored.length) setEdges(restored);
      if (Number.isInteger(data.rounds) && data.rounds >= 1) setRounds(data.rounds);
    } catch (err) {
      console.error('CoordinatorLayout: restore saved edges failed:', err);
    }
  }, [online]);

  const goConfigure = useCallback(async () => {
    if (!pattern) return;
    if (appliedPatternRef.current !== pattern) {
      applyTopology(pattern);
      await restoreSavedEdges(pattern, agents);
    }
    setStep(STEPS.CONFIGURE);
  }, [pattern, applyTopology, restoreSavedEdges, agents]);

  const handleLaunch = useCallback(async () => {
    setLaunching(true);
    setLaunchError(null);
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
      // Persist the drawn graph for this pattern so it survives a reload. Keyed
      // by pattern id, edges-only (never touches the mode roster), node ids
      // mapped to agent names for coordinator-side validation. Best-effort: a
      // failed PUT must not fail an otherwise-successful launch.
      if (online) {
        try {
          const nameById = Object.fromEntries(agents.map((a) => [a.id, a.name]));
          const wire = edges
            .map((e) => ({ from: nameById[e.from], to: nameById[e.to] }))
            .filter((e) => e.from && e.to);
          // Persist under the pattern id (per-pattern UI restore) AND the
          // resolved backend mode (where the coordinator's graph executor reads
          // edges for the now-active mode). Last-launched pattern wins the mode.
          const mode = PATTERN_TO_MODE[pattern] || pattern;
          // Rounds only matters for cyclic graphs (the executor ignores it
          // otherwise); send it under both keys so the active mode iterates.
          const opts = graphHasCycle ? { rounds } : {};
          await Promise.all([
            setModeEdges(pattern, wire, opts),
            mode !== pattern ? setModeEdges(mode, wire, opts) : Promise.resolve(),
          ]);
        } catch (err) {
          console.error('CoordinatorLayout: persist graph edges failed:', err);
        }
      }
      reset();
      setStep(STEPS.WORKSPACE);
    } catch (err) {
      console.error('CoordinatorLayout: launch failed:', err);
      setLaunchError(err.message || 'Launch failed unexpectedly.');
    } finally {
      setLaunching(false);
    }
  }, [launch, pattern, agents, edges, online, rounds, graphHasCycle, reset]);

  return (
    <div className="layout-coordinator">
      <CoordinatorHeader online={online} theme={theme} onSetTheme={onSetTheme} />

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
          onAutotune={applyAutotune}
          onResetGraph={() => applyTopology(pattern)}
          onRestoreDefaults={restoreDefaults}
          showRounds={graphHasCycle}
          rounds={rounds}
          onRoundsChange={setRounds}
          onBack={() => setStep(STEPS.PATTERN)}
          onLaunch={handleLaunch}
        />
      )}

      {step === STEPS.WORKSPACE && (
        <Workspace
          patternName={patternName}
          agents={agents}
          online={online}
          activeAgents={activeAgents}
          kvReadings={kvReadings}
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
        />
      )}
    </div>
  );
}
