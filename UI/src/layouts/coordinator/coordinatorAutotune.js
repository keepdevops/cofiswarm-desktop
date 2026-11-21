// Auto-tune per-agent context so a roster fits the host memory map. Pure: it
// reuses computeRiskEstimate, the same oracle as the launch gate. Context is
// lowered first; a weight-bound roster then proposes smaller models
// (coordinatorAutotuneModels). No plan is computed until that map is in.
import {
  computeRiskEstimate, RAM_WARN_RATIO, fixedCostGb,
} from '../../components/SwarmConfig.risk';
import { shortName } from '../../components/SwarmConfig.helpers';
import { planModelDowngrades, buildAdvice } from './coordinatorAutotuneModels';
import {
  memoryMapReady, mapNotInPlan, REASON_MAP_NOT_IN, REASON_ALREADY_UNDER, REASON_NO_SMALLER,
} from './coordinatorAutotuneGate';

export const MIN_CONTEXT = 1024;   // never tune an agent below this
export const CTX_STEP = 256;       // round context down to this granularity
const TARGET_RATIO = RAM_WARN_RATIO; // ~0.78 → land just under the WARN band
const MAX_ITERS = 12;       // solver iteration bound (loop guard)
// Auto-fill's limit with no Max KV cache set, well under the proxy's 65536.
const FILL_CAP_WHEN_UNSET = 16384;
const DEFAULT_CTX_CAP = 65536; // matches PortGroup.ctx_cap default in the proxy

const floorToStep = (n) => Math.max(0, Math.floor(n / CTX_STEP) * CTX_STEP);

// Build the computeRiskEstimate inputs from a wizard `agents` array. Auto-tune
// still plans against the UI's own estimate (not the proxy's budget) until
// Phase 3 moves its oracle to the proxy.
function riskInputsFor(agents) {
  const roles = agents.map((a) => ({
    name: a.name, model: a.model, engine: a.backend,
    context: a.context, ctx_cap: a.ctx_cap, flash_attn: a.flash_attn,
  }));
  const selected = new Set(agents.map((a) => a.name));
  const roleModels = Object.fromEntries(
    agents.filter((a) => a.model).map((a) => [a.name, a.model]));
  return { roles, selected, roleModels };
}

function project(agents, ctx) {
  const { roles, selected, roleModels } = riskInputsFor(agents);
  return computeRiskEstimate(
    roles, selected, roleModels, ctx.models, ctx.hostMemory, ctx.activeMode, ctx.deployedAgents);
}

// KV floor: projected KV GB if every group were pinned at MIN_CONTEXT. Used to
// detect the weight-bound case (context alone can't reach the budget).
// Uses the group's own per-1k rate: kvGb is charged on the ctx_cap-clamped
// window, so dividing it by the unclamped context × slots would understate it.
function kvAtMinContext(est) {
  return est.groups.reduce((sum, g) => {
    const floorTokens = Math.min(MIN_CONTEXT * g.parallel, g.ctxCap || Infinity);
    return sum + (floorTokens / 1024) * (g.kvRate || 0);
  }, 0);
}

/**
 * Compute a set of lowered per-agent context values that bring the roster under
 * the memory budget. Returns a plan describing what would change; it does NOT
 * mutate `agents` (the caller applies `tuned` via setAgents).
 *
 * @returns {{feasible:boolean, alreadyUnder:boolean, tuned:Object,
 *   beforeGb:number, afterGb:(number|null), targetGb:number, ramTotalGb:number,
 *   perGroupChanges:Array, advice:string[]}}
 */
export function autotuneContexts({ agents, models, hostMemory, activeMode, deployedAgents = [] }) {
  if (!memoryMapReady(hostMemory)) return mapNotInPlan();
  const ctx = { models, hostMemory, activeMode, deployedAgents };
  const before = project(agents, ctx);
  const ramTotalGb = before.ramTotalGb;
  const targetGb = ramTotalGb * TARGET_RATIO;
  const empty = {
    tuned: {}, from: {}, errors: {}, beforeGb: before.totalRamGb, targetGb, ramTotalGb,
    perGroupChanges: [], modelSwapCount: 0,
  };

  // Already within budget → nothing to do. Empty tuned is success, not a failure.
  if (before.totalRamGb <= targetGb) {
    return {
      feasible: true, alreadyUnder: true, afterGb: before.totalRamGb,
      advice: [], reason: REASON_ALREADY_UNDER, ...empty,
    };
  }

  const fixedGb = fixedCostGb(before);
  const kvBudget = targetGb - fixedGb;

  // Map group agent-names → wizard agents so we can lower every agent in a group.
  const byName = new Map(agents.map((a) => [a.name, a]));
  let work = agents.map((a) => ({ ...a }));

  // Weight-bound: even at MIN_CONTEXT the fixed cost + floor KV exceed the
  // budget, so no amount of context tuning gets there. Try smaller models for
  // the heaviest groups before declaring the roster unfittable.
  if (kvBudget <= kvAtMinContext(before)) {
    const plan = planModelDowngrades({
      agents, models, targetGb,
      project: (list) => project(list, ctx),
      kvFloorFor: kvAtMinContext,
    });
    const swapped = project(plan.work, ctx);
    const swappedFixed = fixedCostGb(swapped);
    // Still weight-bound after every available downgrade → genuinely infeasible.
    if (plan.swaps.size === 0 || targetGb - swappedFixed <= kvAtMinContext(swapped)) {
      return {
        feasible: false, alreadyUnder: false, afterGb: null, reason: REASON_NO_SMALLER,
        advice: buildAdvice(swapped, targetGb, { swapsExhausted: true }), ...empty,
      };
    }
    work = plan.work;
  }

  const workByName = new Map(work.map((a) => [a.name, a]));

  let cur = before;
  for (let iter = 0; iter < MAX_ITERS; iter++) {
    cur = project(work, ctx);
    if (cur.totalRamGb <= targetGb) break;
    const curFixed = fixedCostGb(cur);
    const curKvBudget = Math.max(0, targetGb - curFixed);
    const f = cur.totalKvGb > 0 ? Math.min(1, Math.max(0, curKvBudget / cur.totalKvGb)) : 0;
    let changed = false;
    for (const g of cur.groups) {
      // Scale from the context the server actually gets: above ctx_cap / slots
      // the cap already hides the excess, so shrinking from the nominal value
      // would burn iterations without moving KV.
      const effCtx = Math.min(g.perAgentCtx, Math.floor(g.rawCtx / Math.max(1, g.parallel)));
      const next = Math.max(MIN_CONTEXT, floorToStep(effCtx * f));
      if (next < g.perAgentCtx) {
        for (const name of g.agents) {
          const wa = workByName.get(name);
          if (wa) wa.context = next;
        }
        changed = true;
      }
    }
    if (!changed) break; // every group already at floor — can't reduce further
  }

  const after = project(work, ctx);
  const tuned = {};
  const from = {};
  const perGroupByModel = new Map();
  for (const w of work) {
    const orig = byName.get(w.name);
    if (!orig) continue;
    const change = {};
    if (w.context !== orig.context) change.context = w.context;
    if (w.model !== orig.model) change.model = w.model;
    if (Object.keys(change).length > 0) {
      tuned[w.id] = change;
      from[w.id] = { name: orig.name, context: orig.context, model: orig.model };
    }
  }
  for (const g of after.groups) {
    // Key the row off an agent that ACTUALLY changed, not g.agents[0]: agents in
    // one group can start at different contexts, so if agents[0] happened to be
    // untouched the old code would omit a group whose other agents were tuned —
    // making the table under-report what applyAutotune (which writes every entry
    // in `tuned`) actually applies. Reading toCtx from the changed agent's work
    // context ties the displayed value to the applied value by construction.
    // A model downgrade counts as a change too, so a group that was swapped but
    // kept its context still gets a row rather than being applied invisibly.
    const changedName = g.agents.find((n) => {
      const o = byName.get(n);
      const w = workByName.get(n);
      return o && w && (w.context !== o.context || w.model !== o.model);
    });
    if (changedName) {
      const orig = byName.get(changedName);
      const tunedAgent = workByName.get(changedName);
      const swapped = tunedAgent.model !== orig.model;
      perGroupByModel.set(g.key, {
        modelLabel: g.modelLabel, engine: g.engine,
        fromCtx: orig.context ?? g.perAgentCtx, toCtx: tunedAgent.context, agents: g.agents,
        fromModel: swapped ? shortName(orig.model) : null,
        toModel: swapped ? shortName(tunedAgent.model) : null,
      });
    }
  }
  const perGroupChanges = [...perGroupByModel.values()];
  const modelSwapCount = perGroupChanges.filter((c) => c.toModel).length;

  if (after.totalRamGb <= targetGb) {
    return {
      feasible: true, alreadyUnder: false, tuned, from, errors: {},
      beforeGb: before.totalRamGb, afterGb: after.totalRamGb, targetGb, ramTotalGb,
      perGroupChanges, modelSwapCount, advice: [],
    };
  }
  // Hit the MIN_CONTEXT floors and still over → nothing smaller left to try.
  return {
    feasible: false, alreadyUnder: false, tuned, from, errors: {}, reason: REASON_NO_SMALLER,
    beforeGb: before.totalRamGb, afterGb: after.totalRamGb, targetGb, ramTotalGb,
    perGroupChanges, modelSwapCount,
    advice: buildAdvice(after, targetGb, { swapsExhausted: modelSwapCount > 0 }),
  };
}

// Per-agent ceiling: proxy `-c` is context × slots clamped to ctx_cap (default 65536).
function ceilingForGroup(g, byName) {
  const slots = Math.max(1, g.parallel);
  let cap = DEFAULT_CTX_CAP;
  for (const name of g.agents) {
    const a = byName.get(name);
    const c = a && Number.isFinite(a.ctx_cap) && a.ctx_cap > 0 ? a.ctx_cap : FILL_CAP_WHEN_UNSET;
    cap = Math.min(cap, c);
  }
  return floorToStep(cap / slots);
}

/**
 * The upward mirror of autotuneContexts: when the roster shrinks and memory
 * headroom opens up, raise every group's per-agent context to use it, bounded by
 * min(ctx_cap / slots, the TARGET_RATIO memory budget). Pure and React-free; the
 * caller applies `tuned` via setAgents. Reuses computeRiskEstimate (via project)
 * as the same oracle as the launch gate, so it can never push into the OOM band.
 *
 * Only runs when there is headroom — an over-budget roster returns an empty
 * `tuned` and is left to autotuneContexts (down-tune) to make safe.
 *
 * @returns {{tuned:Object, beforeGb:number, afterGb:number, targetGb:number,
 *   ramTotalGb:number, perGroupChanges:Array}}
 */
export function autofillContexts({ agents, models, hostMemory, activeMode, deployedAgents = [] }) {
  if (!memoryMapReady(hostMemory)) {
    return {
      tuned: {}, reason: REASON_MAP_NOT_IN, beforeGb: null, afterGb: null,
      targetGb: null, ramTotalGb: null, perGroupChanges: [],
    };
  }
  const ctx = { models, hostMemory, activeMode, deployedAgents };
  const before = project(agents, ctx);
  const ramTotalGb = before.ramTotalGb;
  const targetGb = ramTotalGb * TARGET_RATIO;
  const empty = {
    tuned: {}, beforeGb: before.totalRamGb, afterGb: before.totalRamGb,
    targetGb, ramTotalGb, perGroupChanges: [],
  };

  // No headroom (already at/over the WARN budget) → down-tune owns this case.
  if (before.totalRamGb >= targetGb) return empty;

  const byName = new Map(agents.map((a) => [a.name, a]));
  const work = agents.map((a) => ({ ...a }));
  const workByName = new Map(work.map((a) => [a.name, a]));

  for (let iter = 0; iter < MAX_ITERS; iter++) {
    const cur = project(work, ctx);
    const curFixed = fixedCostGb(cur);
    const curKvBudget = Math.max(0, targetGb - curFixed);
    // Growth factor > 1 while under budget; land just under the target.
    const f = cur.totalKvGb > 0 ? curKvBudget / cur.totalKvGb : 1;
    if (!(f > 1)) break; // at/over budget → stop
    let changed = false;
    for (const g of cur.groups) {
      const ceiling = ceilingForGroup(g, byName);
      // Grow toward the budget but never past the ctx_cap ceiling or below where
      // we already are (this pass only ever raises context).
      const grown = floorToStep(g.perAgentCtx * f);
      const next = Math.min(ceiling, Math.max(g.perAgentCtx, grown));
      if (next > g.perAgentCtx) {
        for (const name of g.agents) {
          const wa = workByName.get(name);
          // A Context set by hand stays as set.
          if (wa && !wa.context_pinned) {
            wa.context = next;
            changed = true;
          }
        }
      }
    }
    if (!changed) break; // every group at its ceiling → nothing more to give
  }

  const after = project(work, ctx);
  const tuned = {};
  for (const w of work) {
    const orig = byName.get(w.name);
    if (orig && w.context !== orig.context) tuned[w.id] = { context: w.context };
  }
  const perGroupChanges = [];
  for (const g of after.groups) {
    const changedName = g.agents.find((n) => {
      const o = byName.get(n);
      const w = workByName.get(n);
      return o && w && w.context !== o.context;
    });
    if (changedName) {
      const orig = byName.get(changedName);
      const tunedAgent = workByName.get(changedName);
      perGroupChanges.push({
        modelLabel: g.modelLabel, engine: g.engine,
        fromCtx: orig.context ?? g.perAgentCtx, toCtx: tunedAgent.context, agents: g.agents,
      });
    }
  }

  return {
    tuned, beforeGb: before.totalRamGb, afterGb: after.totalRamGb,
    targetGb, ramTotalGb, perGroupChanges,
  };
}
