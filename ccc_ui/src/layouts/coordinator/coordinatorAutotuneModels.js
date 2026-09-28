// Model-downgrade planning for the WEIGHT-BOUND case of autotuneContexts.
//
// Context tuning has a floor: once every group sits at MIN_CONTEXT, the roster
// still costs baseline + model weights, and on a small host (12 GB) that sum
// alone can exceed the budget. The tuner used to stop there and print advice,
// which meant auto-tune did nothing at all on exactly the machines that needed
// it most. This module supplies the missing lever — propose SMALLER MODELS for
// the heaviest groups — so a plan exists instead of a dead end.
//
// Pure and React-free. It never mutates the caller's agents and never applies
// anything itself: it returns a proposed roster, and autotuneContexts folds the
// result into the `tuned` map the user explicitly applies.
import { modelWeightRam } from '../../components/SwarmConfig.risk.helpers';
import { fixedCostGb } from '../../components/SwarmConfig.risk';

const MAX_SWAP_ITERS = 8;   // one group downgraded per pass (loop guard)
const MIN_SAVING_GB = 0.05; // ignore "smaller" models that aren't meaningfully so
// Embedding models (RAG's nomic-embed-text, bge-*, e5-*, …) share the llama
// engine and look like the cheapest rung, but cannot serve a chat agent.
const EMBEDDING_MODEL_RE = /(^|[\/_.-])(embed|embedding|bge|e5|gte|minilm)([\/_.-]|$)/i;
export const isEmbeddingModel = (path) => EMBEDDING_MODEL_RE.test(path || '');

/**
 * Weight (GB) the estimator charges for a single model file. Runs the real
 * modelWeightRam oracle over a one-model group so this can never drift from
 * what computeRiskEstimate charges for the same path.
 */
export function modelGb(modelPath, models) {
  return modelWeightRam({ one: { modelPath } }, models);
}

/**
 * Catalog models that could replace this group's, cheapest-first savings order:
 * same engine (a vLLM path can't be handed to a llama server), strictly smaller,
 * largest-first so the downgrade steps down one rung at a time instead of
 * collapsing straight to the tiniest model in the catalog. Ties break on path so
 * the plan is deterministic.
 */
export function smallerModelsFor(group, models, currentGb) {
  return (models || [])
    .filter((m) => m && m.path && (m.backend || 'llama') === group.engine)
    .filter((m) => !isEmbeddingModel(m.path))
    .map((m) => ({ path: m.path, gb: modelGb(m.path, models) }))
    .filter((c) => c.path !== group.modelPath && c.gb < currentGb - MIN_SAVING_GB)
    .sort((a, b) => (b.gb - a.gb) || (a.path < b.path ? -1 : 1));
}

/**
 * Step the heaviest group down a model rung at a time until the fixed cost
 * (baseline + weights + per-server overhead + mode overhead) plus the KV floor
 * fits the budget — i.e. until context tuning can finish the job on its own.
 *
 * @param project    (agents) => computeRiskEstimate result, bound to the caller's ctx
 * @param kvFloorFor (est) => KV GB with every group pinned at MIN_CONTEXT
 * @returns {{work: Array, swaps: Map<string,{from:string,to:string}>}}
 */
export function planModelDowngrades({ agents, models, targetGb, project, kvFloorFor }) {
  const work = agents.map((a) => ({ ...a }));
  const swaps = new Map(); // agent name → { from, to }

  for (let iter = 0; iter < MAX_SWAP_ITERS; iter++) {
    const est = project(work);
    const fixedGb = fixedCostGb(est);
    if (fixedGb + kvFloorFor(est) <= targetGb) break; // context tuning can take it from here

    // Heaviest group first — downgrading it buys the most budget per swap.
    const ranked = est.groups
      .map((g) => ({ g, gb: modelGb(g.modelPath, models) }))
      .sort((a, b) => b.gb - a.gb);

    let changed = false;
    for (const { g, gb } of ranked) {
      const candidate = smallerModelsFor(g, models, gb)[0];
      if (!candidate) continue; // already the smallest model its engine offers
      for (const name of g.agents) {
        const wa = work.find((a) => a.name === name);
        if (!wa) continue;
        if (!swaps.has(name)) swaps.set(name, { from: wa.model, to: candidate.path });
        else swaps.get(name).to = candidate.path;
        wa.model = candidate.path;
      }
      changed = true;
      break; // re-project before choosing the next group
    }
    if (!changed) break; // every group is at the bottom of its engine's catalog
  }

  // A swap that ended up back at the original model is not a change.
  for (const [name, s] of [...swaps]) if (s.from === s.to) swaps.delete(name);
  return { work, swaps };
}

/**
 * Written remedies for a roster that STILL doesn't fit after context tuning and
 * model downgrades have both been exhausted. Moved here from coordinatorAutotune
 * so it sits next to the downgrade solver whose failure it explains.
 */
export function buildAdvice(est, targetGb, { swapsExhausted = false } = {}) {
  const overGb = Math.max(0, est.totalRamGb - targetGb);
  const advice = [
    `Model weights need ~${est.modelWeightRamGb.toFixed(1)} GB; even at minimum context `
    + `the roster projects ~${est.totalRamGb.toFixed(1)} GB against a ~${targetGb.toFixed(1)} GB target.`,
  ];
  if (swapsExhausted) {
    advice.push(
      'Every group is already on the smallest model its engine offers here — '
      + 'the only remaining lever is fewer agents (or a smaller-quant model in the catalog).');
  }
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
