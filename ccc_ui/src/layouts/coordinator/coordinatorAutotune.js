// Auto-tune per-agent context to bring a Coordinator-wizard roster under the
// projected memory (OOM) budget. Pure and React-free so it is unit-testable and
// can never drift from the launch gate: it reuses computeRiskEstimate as the
// oracle for every projection, exactly as CoordinatorLayout's wizardRisk memo
// and runDeploy's block check do.
//
// Product decision: tune CONTEXT only. If model weight alone exceeds the budget,
// do NOT swap models — return advice (drop agents / pick smaller models) instead.
import {
  computeRiskEstimate, RAM_WARN_RATIO,
} from '../../components/SwarmConfig.risk';

const MIN_CONTEXT = 1024;   // never tune an agent below this
const CTX_STEP = 256;       // round context down to this granularity
const TARGET_RATIO = RAM_WARN_RATIO; // ~0.78 → land just under the WARN band
const MAX_ITERS = 12;       // solver iteration bound (loop guard)

const floorToStep = (n) => Math.max(0, Math.floor(n / CTX_STEP) * CTX_STEP);

// Build the computeRiskEstimate inputs from a wizard `agents` array. MUST mirror
// CoordinatorLayout's wizardRisk memo so the projection here equals the gate.
function riskInputsFor(agents) {
  const roles = agents.map((a) => ({
    name: a.name, model: a.model, engine: a.backend,
    context: a.context, ctx_cap: a.ctx_cap,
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
function kvAtMinContext(est) {
  return est.groups.reduce((sum, g) => {
    const rate = g.perAgentCtx > 0 ? g.kvGb / ((g.perAgentCtx * g.parallel) / 1024) : 0;
    return sum + (MIN_CONTEXT * g.parallel / 1024) * rate;
  }, 0);
}

function buildAdvice(est, targetGb) {
  const overGb = Math.max(0, est.totalRamGb - targetGb);
  const advice = [
    `Model weights need ~${est.modelWeightRamGb.toFixed(1)} GB; even at minimum context `
    + `the roster projects ~${est.totalRamGb.toFixed(1)} GB against a ~${targetGb.toFixed(1)} GB target.`,
  ];
  const heaviest = [...est.groups].sort((a, b) => b.kvGb - a.kvGb)[0]
    || [...est.groups].sort((a, b) => b.parallel - a.parallel)[0];
  if (heaviest) {
    const perAgentGb = est.modelWeightRamGb / Math.max(1, est.groups.length) / Math.max(1, heaviest.parallel);
    const n = Math.max(1, Math.ceil(overGb / Math.max(0.2, perAgentGb)));
    advice.push(
      `Drop ~${n} agent${n > 1 ? 's' : ''}, or move the heaviest group `
      + `(${heaviest.modelLabel}) to a smaller model — dropping a group's last agent `
      + `also frees that model's weight.`);
  }
  if (est.groups.some((g) => g.engine === 'mlx' || g.engine === 'vllm')) {
    advice.push('MLX/vLLM groups carry a higher per-token KV rate, so trimming those helps most.');
  }
  return advice;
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
  const ctx = { models, hostMemory, activeMode, deployedAgents };
  const before = project(agents, ctx);
  const ramTotalGb = before.ramTotalGb;
  const targetGb = ramTotalGb * TARGET_RATIO;
  const empty = {
    tuned: {}, beforeGb: before.totalRamGb, targetGb, ramTotalGb, perGroupChanges: [],
  };

  // Already within budget → nothing to do.
  if (before.totalRamGb <= targetGb) {
    return { feasible: true, alreadyUnder: true, afterGb: before.totalRamGb, advice: [], ...empty };
  }

  const fixedGb = before.baselineGb + before.modelWeightRamGb + before.modeOverheadGb;
  const kvBudget = targetGb - fixedGb;

  // Weight-bound: even at MIN_CONTEXT the fixed cost + floor KV exceed the budget.
  if (kvBudget <= kvAtMinContext(before)) {
    return {
      feasible: false, alreadyUnder: false, afterGb: null,
      advice: buildAdvice(before, targetGb), ...empty,
    };
  }

  // Map group agent-names → wizard agents so we can lower every agent in a group.
  const byName = new Map(agents.map((a) => [a.name, a]));
  const work = agents.map((a) => ({ ...a }));
  const workByName = new Map(work.map((a) => [a.name, a]));

  let cur = before;
  for (let iter = 0; iter < MAX_ITERS; iter++) {
    cur = project(work, ctx);
    if (cur.totalRamGb <= targetGb) break;
    const curFixed = cur.baselineGb + cur.modelWeightRamGb + cur.modeOverheadGb;
    const curKvBudget = Math.max(0, targetGb - curFixed);
    const f = cur.totalKvGb > 0 ? Math.min(1, Math.max(0, curKvBudget / cur.totalKvGb)) : 0;
    let changed = false;
    for (const g of cur.groups) {
      const next = Math.max(MIN_CONTEXT, floorToStep(g.perAgentCtx * f));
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
  const perGroupByModel = new Map();
  for (const w of work) {
    const orig = byName.get(w.name);
    if (orig && w.context !== orig.context) {
      tuned[w.id] = { context: w.context };
    }
  }
  for (const g of after.groups) {
    // Key the row off an agent that ACTUALLY changed, not g.agents[0]: agents in
    // one group can start at different contexts, so if agents[0] happened to be
    // untouched the old code would omit a group whose other agents were tuned —
    // making the table under-report what applyAutotune (which writes every entry
    // in `tuned`) actually applies. Reading toCtx from the changed agent's work
    // context ties the displayed value to the applied value by construction.
    const changedName = g.agents.find((n) => {
      const o = byName.get(n);
      const w = workByName.get(n);
      return o && w && w.context !== o.context;
    });
    if (changedName) {
      const orig = byName.get(changedName);
      const tunedAgent = workByName.get(changedName);
      perGroupByModel.set(g.key, {
        modelLabel: g.modelLabel, engine: g.engine,
        fromCtx: orig.context ?? g.perAgentCtx, toCtx: tunedAgent.context, agents: g.agents,
      });
    }
  }
  const perGroupChanges = [...perGroupByModel.values()];

  if (after.totalRamGb <= targetGb) {
    return {
      feasible: true, alreadyUnder: false, tuned,
      beforeGb: before.totalRamGb, afterGb: after.totalRamGb, targetGb, ramTotalGb,
      perGroupChanges, advice: [],
    };
  }
  // Hit the MIN_CONTEXT floors and still over → weight-bound after all.
  return {
    feasible: false, alreadyUnder: false, tuned,
    beforeGb: before.totalRamGb, afterGb: after.totalRamGb, targetGb, ramTotalGb,
    perGroupChanges, advice: buildAdvice(after, targetGb),
  };
}
