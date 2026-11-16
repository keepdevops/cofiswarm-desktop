import { getModeMemoryWeight } from '../utils/modeManifest';
import { buildRiskGroups, scoreGroups, mlxModelRam, modelWeightRam } from './SwarmConfig.risk.helpers';

// ── Fallback tier ────────────────────────────────────────────────────────────
// Used ONLY when the live host reading is unavailable. These three are one
// coherent set and must be re-tiered together — lowering the total alone makes
// estimateDeployedRamGb() report a baseline larger than the budget and flag a
// minimal roster as OOM-bound. Prefer resolveRamBudget()/hostMemory.total_gb;
// this tier is what we assume when /api/health is down.
//
// Tiered to the smallest SUPPORTED host (12 GB), not a typical one, so an
// unmeasured host is assumed cramped rather than roomy. Was 16 GB (16/6/6),
// which on a 12 GB Linux box assumed 4 GB of RAM that isn't there — and
// 6 + 6 = 12 GB of fixed cost already exceeds a 12 GB host's WARN budget, so a
// minimal roster read as OOM-bound before any KV was counted.
export const RAM_TOTAL_GB    = 12;
// Largest model the 12 GB tier can host: 7B–8B Q4_K_M is 4.0–4.9 GB, but at
// that size nothing else fits; 4 is the practical ceiling (a 7B Q4_K_M).
export const RAM_MODEL_GB    = 4;
// ~2.5 GB OS/wired on a 12 GB host + ~1.5 GB coordinator/proxy/UI. This is the
// tier constant; on a host we CAN measure, use resolveOsFloorGb() — a fixed
// floor is what let a 12 GB box burn 6 GB of phantom baseline while actually
// sitting at 2 GB used.
export const RAM_OS_GB       = 4;
// The OS/process floor may never claim more than this share of a measured host.
// Without it the floor is absolute, so the smaller the machine the larger the
// fraction of it the estimator writes off before doing any work.
export const RAM_OS_MAX_RATIO = 0.3;
export const RAM_BLOCK_RATIO = 0.92; // >92% total → high risk
export const RAM_WARN_RATIO  = 0.78; // >78% total → medium risk
// Derived fallback constants for callers that need absolute GB values
export const RAM_BLOCK_GB = RAM_TOTAL_GB * RAM_BLOCK_RATIO; // ~11.0 GB at 12 GB total
export const RAM_WARN_GB  = RAM_TOTAL_GB * RAM_WARN_RATIO;  // ~9.4 GB at 12 GB total

/**
 * The OS/process baseline floor for a host of this size. Scales the flat
 * RAM_OS_GB tier constant down on small hosts so the floor can never eat more
 * than RAM_OS_MAX_RATIO of the machine. On a 12 GB host this is 3.6 GB, not 6 —
 * the difference is budget the auto-tuner gets to actually spend.
 */
export function resolveOsFloorGb(ramTotalGb = RAM_TOTAL_GB) {
  const total = Number.isFinite(ramTotalGb) && ramTotalGb > 0 ? ramTotalGb : RAM_TOTAL_GB;
  return Math.min(RAM_OS_GB, total * RAM_OS_MAX_RATIO);
}

// budgetVerified=false means ramTotalGb is the assumed fallback, not a reading
// from the host. The band still comes from the numbers, but the hint must not
// assert a budget we never measured — nor name the fallback tier, which reads
// as this machine's size.
export function getRiskBand(totalRamGb, ramTotalGb = RAM_TOTAL_GB, budgetVerified = true) {
  const blockGb = ramTotalGb * RAM_BLOCK_RATIO;
  const warnGb  = ramTotalGb * RAM_WARN_RATIO;
  const gb      = ramTotalGb.toFixed(0);
  const budget  = budgetVerified ? `budget: ${gb} GB` : 'host memory unknown — start the stack to measure it';
  if (totalRamGb > blockGb) return { id: 'high',   label: 'HIGH',   budgetVerified, hint: `Projected OOM — reduce agents or context (${budget})` };
  if (totalRamGb > warnGb)  return { id: 'medium', label: 'MEDIUM', budgetVerified, hint: `Elevated memory pressure — watch for slowdowns (${budget})` };
  return budgetVerified
    ? { id: 'low', label: 'LOW', budgetVerified, hint: `Well within ${gb} GB memory budget` }
    : { id: 'low', label: 'LOW', budgetVerified, hint: 'Host memory unknown — start the stack to measure this machine, headroom unconfirmed' };
}

/**
 * Resolve the memory budget for this host. Always prefer the live reading —
 * the constants above are a last resort for when /api/health is down, not a
 * description of the machine. Callers that band or threshold on absolute GB
 * should use this instead of RAM_WARN_GB / RAM_BLOCK_GB, which are frozen to
 * the fallback total and are wrong on any host that isn't that size.
 */
export function resolveRamBudget(hostMemory) {
  const totalGb = hostMemory?.ok && Number.isFinite(hostMemory.total_gb)
    ? hostMemory.total_gb : null;
  const ramTotalGb = totalGb ?? RAM_TOTAL_GB;
  const { gpuLimitGb, gpuLimitSource } = resolveGpuLimit(hostMemory);
  return {
    ramTotalGb,
    budgetVerified: totalGb != null,
    gpuLimitGb,
    gpuLimitSource,
    // On a Mac the GPU limit (Metal's working set) is the real ceiling — the
    // proxy budgets against it — so warn there instead of at a fixed ratio.
    warnGb:  gpuLimitGb ?? ramTotalGb * RAM_WARN_RATIO,
    blockGb: ramTotalGb * RAM_BLOCK_RATIO,
  };
}

/** The GPU's memory ceiling from /api/memory (Apple: Metal working set); null when unknown. */
export function resolveGpuLimit(hostMemory) {
  const gb = hostMemory?.ok && Number.isFinite(hostMemory.gpu_limit_gb) && hostMemory.gpu_limit_gb > 0
    ? hostMemory.gpu_limit_gb : null;
  return { gpuLimitGb: gb, gpuLimitSource: gb != null ? (hostMemory.gpu_limit_source ?? null) : null };
}

/**
 * The part of an estimate that does NOT move when per-agent context changes:
 * OS baseline + model weights + per-server runtime overhead + mode overhead.
 * The auto-tuners subtract this from the budget to get the KV budget they can
 * actually spend, so every caller must agree on what counts as fixed — hence
 * one definition here rather than the same sum written out at each call site.
 */
export function fixedCostGb(est) {
  if (!est) return 0;
  return est.baselineGb + est.modelWeightRamGb
    + (est.serverOverheadGb || 0) + est.modeOverheadGb;
}

export function riskBandId(band) {
  if (!band) return 'low';
  return typeof band === 'object' ? band.id : band;
}

export function computeRiskEstimate(roles, selected, roleModels, models, hostMemory = null, activeMode = null, deployedAgents = []) {
  const { groups, readyAgents } = buildRiskGroups(roles, selected, roleModels, models);
  const computed         = scoreGroups(groups, models);
  const modelWeightRamGb = modelWeightRam(groups, models);
  const mlxModelRamGb    = mlxModelRam(groups, models); // kept for return value / UI breakdown
  const totalKvGb        = computed.reduce((sum, g) => sum + g.kvGb, 0);
  // Per-server runtime/graph/slot buffers. Deliberately NOT inside kvGb: it does
  // not scale with context, and the auto-tuner derives each group's per-token
  // rate by dividing kvGb by its token count. Folding a fixed cost in there
  // would make it believe lowering context reclaims memory that it cannot.
  const serverOverheadGb = computed.reduce((sum, g) => sum + g.overheadGb, 0);

  const liveUsedGb  = hostMemory?.ok && Number.isFinite(hostMemory.used_gb)  ? hostMemory.used_gb  : null;
  const liveTotalGb = hostMemory?.ok && Number.isFinite(hostMemory.total_gb) ? hostMemory.total_gb : null;
  const budgetVerified = liveTotalGb != null;
  const ramTotalGb  = liveTotalGb ?? RAM_TOTAL_GB;

  // Baseline = RAM already used by everything that ISN'T this swarm (OS, the
  // coordinator/proxy/UI, other apps). Prefer the live host reading so a busy
  // machine is accounted for instead of a fixed OS constant; subtract the weight
  // of the currently-deployed swarm (a re-deploy tears it down first) so it isn't
  // double-counted with this config's weights below. Fall back to the floor,
  // which is sized against THIS host (resolveOsFloorGb) rather than flat.
  const deployedRoleModels = {};
  (deployedAgents || []).forEach(a => { if (a?.model) deployedRoleModels[a.name] = a.model; });
  const { groups: deployedGroups } = buildRiskGroups(
    deployedAgents || [], new Set((deployedAgents || []).map(a => a?.name)), deployedRoleModels, models);
  const deployedWeightGb = modelWeightRam(deployedGroups, models);
  const osFloorGb = resolveOsFloorGb(ramTotalGb);
  const baselineGb = liveUsedGb != null
    ? Math.max(osFloorGb, liveUsedGb - deployedWeightGb)
    : osFloorGb;

  const ramSource      = liveUsedGb != null ? 'live' : 'estimate';
  const modeWeight     = getModeMemoryWeight(activeMode);
  const modeOverheadGb = (modeWeight - 1) * 1.5;
  const totalRamGb     = baselineGb + modelWeightRamGb + totalKvGb + serverOverheadGb + modeOverheadGb;
  const band           = getRiskBand(totalRamGb, ramTotalGb, budgetVerified);
  const warnGb         = ramTotalGb * RAM_WARN_RATIO;
  // liveRamHigh: host is currently under pressure regardless of our projection
  const liveRamHigh    = liveUsedGb !== null && liveUsedGb > warnGb;

  const blockGb = ramTotalGb * RAM_BLOCK_RATIO;
  // What the GPU must hold (weights + KV + per-server buffers), against its limit.
  const { gpuLimitGb, gpuLimitSource } = resolveGpuLimit(hostMemory);
  const gpuUseGb = modelWeightRamGb + totalKvGb + serverOverheadGb;
  const blockedGroups = [
    ...computed.filter(g => g.riskLevel === 'block'),
    ...(totalRamGb > blockGb ? computed : []),
  ].filter((g, i, arr) => arr.indexOf(g) === i);

  const warnGroups = computed.filter(g => g.riskLevel === 'warn');

  return {
    groups: computed.sort((a, b) => b.kvGb - a.kvGb),
    readyAgents, totalScore: totalRamGb, totalRamGb, ramTotalGb, totalKvGb,
    modelWeightRamGb, mlxModelRamGb, modeOverheadGb, serverOverheadGb,
    baselineGb, osFloorGb, deployedWeightGb, activeMode,
    liveUsedGb, liveTotalGb, ramSource, liveRamHigh, budgetVerified, warnGb, blockGb,
    band, blockedGroups, warnGroups, gpuLimitGb, gpuLimitSource, gpuUseGb,
  };
}

