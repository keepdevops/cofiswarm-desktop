import React, { useState, useCallback } from 'react';
import './coordinator.css';
import CoordinatorHeader from './CoordinatorHeader';
import PatternPicker from './PatternPicker';
import ConfigureAgents from './ConfigureAgents';
import Workspace from './Workspace';
import { PATTERNS, DEFAULT_AGENTS, DEFAULT_EDGES } from './coordinatorData';

const STEPS = { PATTERN: 'pattern', CONFIGURE: 'configure', WORKSPACE: 'workspace' };

/**
 * CofiSwarm Coordinator — a self-contained three-step wizard:
 *   1. Choose a coordination pattern
 *   2. Configure the agent roster + execution graph
 *   3. Launch the live workspace session
 *
 * Registered as the `coordinator` layout (see layouts/registry.js); activate
 * with ?layout=coordinator. Owns its own state and does not depend on the live
 * backend prop bag, so it renders standalone.
 */
export default function CoordinatorLayout() {
  const [step, setStep] = useState(STEPS.PATTERN);
  const [pattern, setPattern] = useState(null);
  const [agents, setAgents] = useState(() => DEFAULT_AGENTS.map((a) => ({ ...a })));
  const [edges, setEdges] = useState(() => DEFAULT_EDGES.map((e) => ({ ...e })));

  const patternName = PATTERNS.find((p) => p.id === pattern)?.name ?? 'Orchestrator';

  const goConfigure = useCallback(() => { if (pattern) setStep(STEPS.CONFIGURE); }, [pattern]);

  return (
    <div className="layout-coordinator">
      <CoordinatorHeader />

      {step === STEPS.PATTERN && (
        <PatternPicker selected={pattern} onSelect={setPattern} onNext={goConfigure} />
      )}

      {step === STEPS.CONFIGURE && (
        <ConfigureAgents
          patternName={patternName}
          agents={agents} edges={edges}
          setAgents={setAgents} setEdges={setEdges}
          onBack={() => setStep(STEPS.PATTERN)}
          onLaunch={() => setStep(STEPS.WORKSPACE)}
        />
      )}

      {step === STEPS.WORKSPACE && (
        <Workspace
          patternName={patternName} agents={agents}
          onConfigure={() => setStep(STEPS.CONFIGURE)}
        />
      )}
    </div>
  );
}
