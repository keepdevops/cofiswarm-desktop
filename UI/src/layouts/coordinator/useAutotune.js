import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { autotuneContexts, autofillContexts } from './coordinatorAutotune';
import { fillSignature, planSignature } from './coordinatorAutotuneKeys';
import { memoryMapReady, canApplyAutotune, REASON_ALREADY_UNDER } from './coordinatorAutotuneGate';
import { commitProposal, dropFromPlan, appendToPlan } from './workspaceAutotunePlan';

// Solver output that should replace an unedited plan. Edits keep `baseStamp`
// so a drag (same projection) does not wipe them.
function solverStamp(solved) {
  return JSON.stringify({
    reason: solved?.reason || '',
    alreadyUnder: !!solved?.alreadyUnder,
    tuned: solved?.tuned || {},
    advice: solved?.advice || [],
  });
}

/**
 * The plan Apply sends is `autotune`. Workspace edits update that object.
 * `tunedPlan` is only the sticky snapshot taken at apply time.
 */
export function useAutotune({
  agents, setAgents, fillAgents, models, hostMemory, activeMode, deployedAgents = [],
}) {
  const solved = useMemo(() => autotuneContexts({
    agents, models, hostMemory, activeMode, deployedAgents,
  }), [agents, models, hostMemory, activeMode, deployedAgents]);
  const stamp = solverStamp(solved);

  const [plan, setPlan] = useState(() => ({ ...solved, baseStamp: stamp }));
  useEffect(() => {
    setPlan((prev) => (prev?.baseStamp === stamp ? prev : { ...solved, baseStamp: stamp }));
  }, [stamp, solved]);

  const mapReady = memoryMapReady(hostMemory);
  const canApply = canApplyAutotune(plan, mapReady);

  const [tunedPlan, setTunedPlan] = useState(null);
  const clearTunedPlan = useCallback(() => setTunedPlan(null), []);

  const applyAutotune = useCallback(() => {
    if (!canApplyAutotune(plan, mapReady)) {
      const reason = plan?.reason;
      if (!reason) console.error('useAutotune: empty plan with no reason — refusing to apply');
      else if (reason === REASON_ALREADY_UNDER) console.info(`useAutotune: ${reason} — Apply stays off`);
      else console.warn(`useAutotune: apply requested with an empty plan — ${reason}`);
      return;
    }
    const tuned = plan.tuned || {};
    const next = agents.map((a) => {
      const change = tuned[a.id];
      if (!change) return a;
      const patch = {};
      if (change.context != null) patch.context = change.context;
      if (change.model != null) patch.model = change.model;
      return Object.keys(patch).length ? { ...a, ...patch } : a;
    });
    setAgents(next);
    setTunedPlan({ ...plan, signature: planSignature(next, models) });
  }, [plan, mapReady, agents, setAgents, models]);

  const guard = useCallback((label, fn) => {
    if (!mapReady) {
      console.error(`useAutotune: map not in yet — ${label} refused`);
      return;
    }
    fn();
  }, [mapReady]);

  const editProposal = useCallback((agentId, field, value) => {
    guard('change', () => {
      const { plan: next, error } = commitProposal(plan, { agentId, field, value, models, agents });
      if (error) console.error(`useAutotune: ${error}`);
      setPlan(next?.baseStamp ? next : { ...next, baseStamp: plan?.baseStamp });
    });
  }, [guard, plan, models, agents]);

  const dropProposal = useCallback((agentId) => {
    guard('delete', () => {
      setPlan((prev) => ({ ...dropFromPlan(prev, agentId), baseStamp: prev?.baseStamp }));
    });
  }, [guard]);

  const appendProposal = useCallback((agentId) => {
    guard('append', () => {
      const { plan: next, error } = appendToPlan(plan, agents, agentId);
      if (error) console.error(`useAutotune: ${error}`);
      setPlan({ ...next, baseStamp: plan?.baseStamp });
    });
  }, [guard, plan, agents]);

  const planKey = useMemo(() => planSignature(agents, models), [agents, models]);
  useEffect(() => {
    if (!tunedPlan || tunedPlan.signature === planKey) return;
    console.info('useAutotune: roster or model catalogue changed since the last '
      + 'auto-tune — dropping the stale plan');
    setTunedPlan(null);
  }, [planKey, tunedPlan]);

  const fillKey = useMemo(() => fillSignature(agents, models), [agents, models]);
  const lastFilledRef = useRef(null);
  useEffect(() => {
    if (!mapReady) return;
    if (lastFilledRef.current === fillKey) return;
    lastFilledRef.current = fillKey;
    const { tuned } = autofillContexts({
      agents, models, hostMemory, activeMode, deployedAgents,
    });
    if (tuned && Object.keys(tuned).length > 0) {
      if (fillAgents) fillAgents(tuned);
      else setAgents((list) => list.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillKey, hostMemory, mapReady, activeMode, deployedAgents, setAgents, fillAgents]);

  return {
    autotune: plan, applyAutotune, tunedPlan, clearTunedPlan, canApply,
    editProposal, dropProposal, appendProposal,
  };
}
