import {
  getRiskBand,
  resolveRamBudget,
  riskBandId,
} from '../components/SwarmConfig.risk';
import { getModeMemoryWeight } from './modeManifest';

const KV_USAGE_WARN = 0.85;

/** KV slot pressure (llama-server) — distinct from system RAM. */
export function maxKvUsage(kvReadings) {
  const live = (kvReadings || []).filter(
    r => r?.ok && r.backend !== 'mlx' && Number.isFinite(r.usage),
  );
  if (!live.length) return null;
  return Math.max(...live.map(r => r.usage));
}

/**
 * RAM GB for banding: the live host reading only. With no reading there is no
 * number (`ramGb` null, source 'unknown'); the UI does not guess one — the
 * proxy's plan budget is the projection.
 */
export function resolveRamGb({ hostMemory }) {
  if (hostMemory?.ok && Number.isFinite(hostMemory.used_gb))
    return { ramGb: hostMemory.used_gb, ramSource: 'host' };
  return { ramGb: null, ramSource: 'unknown' };
}

export function assessMemoryPressure({ activeAgents = [], activeMode, kvReadings = [], hostMemory = null }) {
  const agentCount = activeAgents.length;
  const { ramGb, ramSource } = resolveRamGb({ hostMemory });
  // Band against THIS host's RAM when we can read it. Previously this banded
  // every machine against the 36 GB fallback, so an 11 GB host was told a
  // 30 GB projection was comfortable.
  const { ramTotalGb, budgetVerified, warnGb, blockGb } = resolveRamBudget(hostMemory);
  const band = getRiskBand(ramGb ?? 0, ramTotalGb, budgetVerified);
  const bandId = ramGb == null ? 'low' : riskBandId(band);
  const kvMax = maxKvUsage(kvReadings);
  const modeWeight = getModeMemoryWeight(activeMode);
  const heavyMode = modeWeight >= 2;
  const ramLabel = 'System RAM'; // only a live host reading is ever banded
  // Never name the fallback tier as this machine's size.
  const onHost = budgetVerified ? `on ${ramTotalGb.toFixed(0)}GB machine` : 'on this machine (memory size unknown)';
  const onBudget = budgetVerified ? `on ${ramTotalGb.toFixed(0)}GB budget` : '(memory size unknown)';

  const warnings = [];

  if (bandId === 'high') {
    warnings.push(
      `${ramLabel} ~${ramGb.toFixed(1)}GB exceeds ${blockGb.toFixed(1)}GB — risk of OOM ${onHost}`,
    );
  } else if (bandId === 'medium') {
    warnings.push(
      `${ramLabel} ~${ramGb.toFixed(1)}GB — ${warnGb.toFixed(1)}GB warn threshold ${onBudget}`,
    );
  }

  if (heavyMode && bandId !== 'low') {
    warnings.push(`${activeMode} mode runs sequential stages — higher peak memory`);
  }

  if (agentCount >= 8 && (bandId !== 'low' || heavyMode)) {
    warnings.push(`${agentCount} agents deployed — trim roster under memory pressure`);
  }

  if (kvMax != null && kvMax >= KV_USAGE_WARN) {
    warnings.push(
      `KV cache slots ${Math.round(kvMax * 100)}% full (llama-server) — distinct from system RAM`,
    );
  }

  return {
    estimatedRamGb: ramGb,
    ramSource,
    hostMemory,
    ramTotalGb,
    budgetVerified,
    band,
    bandId,
    agentCount,
    modeWeight,
    kvMax,
    warnings,
    shouldWarnOnSubmit: bandId !== 'low' || (kvMax != null && kvMax >= KV_USAGE_WARN),
    suggestFlatMode: heavyMode && bandId !== 'low',
    suggestSafeProfile: bandId !== 'low',
  };
}
