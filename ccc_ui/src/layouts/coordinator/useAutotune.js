import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { autotuneContexts, autofillContexts } from './coordinatorAutotune';
import { fillSignature, planSignature } from './coordinatorAutotuneKeys';

/**
 * Owns the Coordinator wizard's auto-tune state: the live plan, the downward
 * apply, the upward auto-fill, and the sticky table shown after an apply.
 *
 * Extracted from CoordinatorLayout, which was well past the per-file budget and
 * where the sticky plan had no invalidation at all — see coordinatorAutotuneKeys
 * for the staleness this is built to prevent.
 *
 * The solvers themselves (coordinatorAutotune.js) are untouched and remain pure;
 * this hook only decides WHEN they run and HOW LONG their output stays on screen.
 *
 * @returns {{autotune:Object, applyAutotune:Function, tunedPlan:(Object|null),
 *   clearTunedPlan:Function}}
 */
export function useAutotune({
  agents, setAgents, models, hostMemory, activeMode, deployedAgents = [],
}) {
  // Auto-tune plan: lowered per-agent contexts that fit the roster under budget.
  // Same inputs/deps as CoordinatorLayout's wizardRisk memo so the advisor panel
  // stays in sync with the launch gate; applying it writes the tuned contexts
  // back and wizardRisk recomputes.
  const autotune = useMemo(() => autotuneContexts({
    agents, models, hostMemory, activeMode, deployedAgents,
  }), [agents, models, hostMemory, activeMode, deployedAgents]);

  // Sticky Auto-tune table: retain the applied plan so the table stays up after
  // applying (which drops risk to LOW and would otherwise unmount the whole
  // advisor). Written ONLY by applyAutotune below — it used to be latched by an
  // effect the moment a non-empty plan merely EXISTED, which meant the resolved
  // view claimed "Auto-tune applied" for a plan the user had never clicked.
  const [tunedPlan, setTunedPlan] = useState(null);
  const clearTunedPlan = useCallback(() => setTunedPlan(null), []);

  const applyAutotune = useCallback(() => {
    const tuned = autotune?.tuned || {};
    if (Object.keys(tuned).length === 0) {
      console.warn('useAutotune: apply requested with an empty plan — ignoring');
      return;
    }
    // Build the next roster explicitly rather than via a setAgents updater: the
    // stamp has to describe the POST-apply roster, otherwise the plan would
    // invalidate itself on the very write that applies it.
    const next = agents.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a));
    setAgents(next);
    setTunedPlan({ ...autotune, signature: planSignature(next, models) });
  }, [autotune, agents, setAgents, models]);

  // Drop the sticky table as soon as the roster or the model catalogue drifts
  // from what the plan was computed against. This is the fix for the reported
  // bug: deleting an agent (from the roster list OR the graph) used to leave the
  // table naming that agent, because nothing ever cleared it but Restore Defaults.
  const planKey = useMemo(() => planSignature(agents, models), [agents, models]);
  useEffect(() => {
    if (!tunedPlan || tunedPlan.signature === planKey) return;
    console.info('useAutotune: roster or model catalogue changed since the last '
      + 'auto-tune — dropping the stale plan');
    setTunedPlan(null);
  }, [planKey, tunedPlan]);

  // Auto-fill: when the roster's shape changes (an agent added/removed, or a
  // model/backend/ctx_cap swapped), the freed or consumed KV headroom is handed
  // back by raising every survivor's per-agent context to min(ctx_cap/slots,
  // budget). Keyed on fillSignature — which excludes `context` — so a user's
  // manual context edit is never clobbered, and the idempotent solver converges
  // in one pass (re-running a filled roster is a no-op). Down-tune (autotune)
  // still owns the over-budget case; fill only runs when there is headroom, so
  // the two never fight.
  const fillKey = useMemo(() => fillSignature(agents, models), [agents, models]);
  const lastFilledRef = useRef(null);
  useEffect(() => {
    if (lastFilledRef.current === fillKey) return;
    lastFilledRef.current = fillKey;
    const { tuned } = autofillContexts({
      agents, models, hostMemory, activeMode, deployedAgents,
    });
    if (tuned && Object.keys(tuned).length > 0) {
      setAgents((list) => list.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillKey, hostMemory, activeMode, deployedAgents, setAgents]);

  return { autotune, applyAutotune, tunedPlan, clearTunedPlan };
}
