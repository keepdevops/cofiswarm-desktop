import React, { useState, useCallback, useEffect, useRef } from 'react';
import './coordinator.css';
import CoordinatorHeader from './CoordinatorHeader';
import PatternPicker from './PatternPicker';
import ConfigureAgents from './ConfigureAgents';
import Workspace from './Workspace';
import { useBrewConfig } from '../useBrewConfig';
import { useDeploy } from '../../components/SwarmConfig.deploy';
import { useCoordinatorWiring } from './useCoordinatorWiring';
import { PATTERNS, DEFAULT_EDGES, rolesToAgents } from './coordinatorData';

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
    responses, finalAnswer, loading, error, currentSession, lastMeta,
    stageOutputs, onSubmit,
  } = props;

  const [step, setStep] = useState(STEPS.PATTERN);
  const [pattern, setPattern] = useState(null);
  const [agents, setAgents] = useState(() => rolesToAgents(null));
  const [edges, setEdges] = useState(() => DEFAULT_EDGES.map((e) => ({ ...e })));
  const [launching, setLaunching] = useState(false);
  const seededRef = useRef(false);

  const brewConfig = useBrewConfig({ online, activeAgents, hostMemory, activeMode });
  const { status: deployStatus, statusMsg, deploy, reset } =
    useDeploy({ onDeployed });
  const { launch } = useCoordinatorWiring({ brewConfig, deploy, onModeChange });

  // Seed the roster from the live swarm roles once they load, but never clobber
  // edits already in flight (seed exactly once per roles arrival).
  useEffect(() => {
    if (seededRef.current) return;
    if (brewConfig.roles && brewConfig.roles.length > 0) {
      setAgents(rolesToAgents(brewConfig.roles, brewConfig.roleModels));
      seededRef.current = true;
    }
  }, [brewConfig.roles, brewConfig.roleModels]);

  const patternName = PATTERNS.find((p) => p.id === pattern)?.name ?? 'Orchestrator';
  const modelNames = (brewConfig.models || []).map((m) => m.name).filter(Boolean);

  const goConfigure = useCallback(() => { if (pattern) setStep(STEPS.CONFIGURE); }, [pattern]);

  const handleLaunch = useCallback(async () => {
    setLaunching(true);
    try {
      await launch(pattern, agents);
    } catch (err) {
      console.error('CoordinatorLayout: launch failed:', err);
    } finally {
      setLaunching(false);
      reset();
      setStep(STEPS.WORKSPACE);
    }
  }, [launch, pattern, agents, reset]);

  return (
    <div className="layout-coordinator">
      <CoordinatorHeader online={online} />

      {step === STEPS.PATTERN && (
        <PatternPicker selected={pattern} onSelect={setPattern} onNext={goConfigure} />
      )}

      {step === STEPS.CONFIGURE && (
        <ConfigureAgents
          patternName={patternName}
          agents={agents} edges={edges}
          setAgents={setAgents} setEdges={setEdges}
          models={modelNames}
          launching={launching}
          deployStatus={deployStatus}
          deployMsg={statusMsg}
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
          responses={responses}
          finalAnswer={finalAnswer}
          loading={loading}
          error={error}
          currentSession={currentSession}
          lastMeta={lastMeta}
          stageOutputs={stageOutputs}
          onSubmit={onSubmit}
          onConfigure={() => setStep(STEPS.CONFIGURE)}
        />
      )}
    </div>
  );
}
