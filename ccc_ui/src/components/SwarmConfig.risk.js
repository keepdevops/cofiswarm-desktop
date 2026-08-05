import { getModeMemoryWeight } from '../utils/modeManifest';
import { buildRiskGroups, scoreGroups, mlxModelRam, modelWeightRam } from './SwarmConfig.risk.helpers';

// ── Fallback tier ────────────────────────────────────────────────────────────
// Used ONLY when the live host reading is unavailable. These three are one
// coherent set and must be re-tiered together — lowering the total alone makes
// estimateDeployedRamGb() report a baseline larger than the budget and flag a
// minimal roster as OOM-bound. Prefer resolveRamBudget()/hostMemory.total_gb;
// this tier is what we assume when /api/health is down.
//
// Tiered to the smallest SUPPORTED host (16 GB — see `_ram_tier` in
// swarm-config-16gb.json), not a typical one, so an unmeasured host is assumed
// cramped rather than roomy. Was a 36 GB Mac (36/17/9), which meant a downed
// health endpoint turned an OOM-bound config into a confident "LOW".
export const RAM_TOTAL_GB    = 16;
// Largest model the 16 GB tier can host: 8B–9B Q4_K_M is 4.9–5.8 GB; 6 is
// conservative. Was 17 (a 26B Q4_K_M) — unloadable on this tier.
export const RAM_MODEL_GB    = 6;
// ~3.5 GB OS/wired on a 16 GB host + ~2.5 GB coordinator/proxy/UI/browser. The
// process half doesn't scale with RAM, so only the wired half shrinks from 9.
export const RAM_OS_GB       = 6;
export const RAM_BLOCK_RATIO = 0.92; // >92% total → high risk
export const RAM_WARN_RATIO  = 0.78; // >78% total → medium risk
// Derived fallback constants for callers that need absolute GB values
export const RAM_BLOCK_GB = RAM_TOTAL_GB * RAM_BLOCK_RATIO; // ~33 GB at 36 GB total
export const RAM_WARN_GB  = RAM_TOTAL_GB * RAM_WARN_RATIO;  // ~28 GB at 36 GB total

// budgetVerified=false means ramTotalGb is the assumed fallback, not a reading
// from the host. The band still comes from the numbers, but the hint must not
// assert a budget we never measured.
export function getRiskBand(totalRamGb, ramTotalGb = RAM_TOTAL_GB, budgetVerified = true) {
  const blockGb = ramTotalGb * RAM_BLOCK_RATIO;
  const warnGb  = ramTotalGb * RAM_WARN_RATIO;
  const gb      = ramTotalGb.toFixed(0);
  const budget  = budgetVerified ? `budget: ${gb} GB` : `assuming ${gb} GB — host total unavailable`;
  if (totalRamGb > blockGb) return { id: 'high',   label: 'HIGH',   budgetVerified, hint: `Projected OOM — reduce agents or context (${budget})` };
  if (totalRamGb > warnGb)  return { id: 'medium', label: 'MEDIUM', budgetVerified, hint: `Elevated memory pressure — watch for slowdowns (${budget})` };
  return budgetVerified
    ? { id: 'low', label: 'LOW', budgetVerified, hint: `Well within ${gb} GB memory budget` }
    : { id: 'low', label: 'LOW', budgetVerified, hint: `Within an assumed ${gb} GB budget — host total unavailable, headroom unconfirmed` };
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
  return {
    ramTotalGb,
    budgetVerified: totalGb != null,
    warnGb:  ramTotalGb * RAM_WARN_RATIO,
    blockGb: ramTotalGb * RAM_BLOCK_RATIO,
  };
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

  const liveUsedGb  = hostMemory?.ok && Number.isFinite(hostMemory.used_gb)  ? hostMemory.used_gb  : null;
  const liveTotalGb = hostMemory?.ok && Number.isFinite(hostMemory.total_gb) ? hostMemory.total_gb : null;
  const budgetVerified = liveTotalGb != null;
  const ramTotalGb  = liveTotalGb ?? RAM_TOTAL_GB;

  // Baseline = RAM already used by everything that ISN'T this swarm (OS, the
  // coordinator/proxy/UI, other apps). Prefer the live host reading so a busy
  // machine is accounted for instead of a fixed OS constant; subtract the weight
  // of the currently-deployed swarm (a re-deploy tears it down first) so it isn't
  // double-counted with this config's weights below. Fall back to RAM_OS_GB.
  const deployedRoleModels = {};
  (deployedAgents || []).forEach(a => { if (a?.model) deployedRoleModels[a.name] = a.model; });
  const { groups: deployedGroups } = buildRiskGroups(
    deployedAgents || [], new Set((deployedAgents || []).map(a => a?.name)), deployedRoleModels, models);
  const deployedWeightGb = modelWeightRam(deployedGroups, models);
  const baselineGb = liveUsedGb != null
    ? Math.max(RAM_OS_GB, liveUsedGb - deployedWeightGb)
    : RAM_OS_GB;

  const ramSource      = liveUsedGb != null ? 'live' : 'estimate';
  const modeWeight     = getModeMemoryWeight(activeMode);
  const modeOverheadGb = (modeWeight - 1) * 1.5;
  const totalRamGb     = baselineGb + modelWeightRamGb + totalKvGb + modeOverheadGb;
  const band           = getRiskBand(totalRamGb, ramTotalGb, budgetVerified);
  const warnGb         = ramTotalGb * RAM_WARN_RATIO;
  // liveRamHigh: host is currently under pressure regardless of our projection
  const liveRamHigh    = liveUsedGb !== null && liveUsedGb > warnGb;

  const blockGb = ramTotalGb * RAM_BLOCK_RATIO;
  const blockedGroups = [
    ...computed.filter(g => g.riskLevel === 'block'),
    ...(totalRamGb > blockGb ? computed : []),
  ].filter((g, i, arr) => arr.indexOf(g) === i);

  const warnGroups = computed.filter(g => g.riskLevel === 'warn');

  return {
    groups: computed.sort((a, b) => b.kvGb - a.kvGb),
    readyAgents, totalScore: totalRamGb, totalRamGb, ramTotalGb, totalKvGb,
    modelWeightRamGb, mlxModelRamGb, modeOverheadGb, baselineGb, deployedWeightGb, activeMode,
    liveUsedGb, liveTotalGb, ramSource, liveRamHigh, budgetVerified, warnGb, blockGb,
    band, blockedGroups, warnGroups,
  };
}

