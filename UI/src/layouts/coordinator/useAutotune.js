import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { planFromProxy } from './coordinatorAutotuneProxy';
import { planSignature } from './coordinatorAutotuneKeys';
import {
  canApplyAutotune, mapNotInPlan, REASON_ALREADY_UNDER,
} from './coordinatorAutotuneGate';
import { commitProposal, dropFromPlan, appendToPlan } from './workspaceAutotunePlan';
import { autotuneRoster } from '../../api/client';

function solverStamp(solved) {
  return JSON.stringify({
    reason: solved?.reason || '',
    alreadyUnder: !!solved?.alreadyUnder,
    tuned: solved?.tuned || {},
    advice: solved?.advice || [],
  });
}

/**
 * Advisor plan from POST /api/configure/autotune. Apply writes `tuned` onto
 * the draft roster. Workspace row edits change that same object.
 */
export function useAutotune({ agents, setAgents, models, budget }) {
  const [proxySolved, setProxySolved] = useState(null);
  const ticket = useRef(0);
  const sentAgents = JSON.stringify((agents || []).map((a) => ({
    id: a.id, name: a.name, model: a.model, backend: a.backend, context: a.context,
    ctx_cap: a.ctx_cap, context_pinned: a.context_pinned,
  })));
  useEffect(() => {
    if (!budget || budget.host_known !== true) {
      setProxySolved({ ...mapNotInPlan(), fromProxy: true });
      return undefined;
    }
    const n = ++ticket.current;
    const timer = setTimeout(async () => {
      try {
        const body = await autotuneRoster(agents, 'fit');
        if (n !== ticket.current) return;
        setProxySolved(planFromProxy(agents, body));
      } catch (e) {
        console.error('useAutotune: the proxy could not auto-tune the roster:', e);
        if (n !== ticket.current) return;
        setProxySolved({ ...mapNotInPlan(), fromProxy: true });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [budget, sentAgents, agents]);

  const waiting = useMemo(() => ({ ...mapNotInPlan(), fromProxy: true }), []);
  const solved = proxySolved || waiting;
  const stamp = solverStamp(solved);

  const [plan, setPlan] = useState(() => ({ ...solved, baseStamp: stamp }));
  useEffect(() => {
    setPlan((prev) => (prev?.baseStamp === stamp ? prev : { ...solved, baseStamp: stamp }));
  }, [stamp, solved]);

  const mapReady = budget?.host_known === true;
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

  return {
    autotune: plan, applyAutotune, tunedPlan, clearTunedPlan, canApply,
    editProposal, dropProposal, appendProposal,
  };
}
