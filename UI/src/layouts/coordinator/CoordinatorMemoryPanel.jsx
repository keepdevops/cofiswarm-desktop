import React from 'react';
import { usagePct } from './metricHistory';

/**
 * Per-model-group memory panel for the Choose Coordinator Agents step. Always
 * on (unlike RiskAdvisor, which only appears under memory pressure): it shows
 * what each model group costs now and what dropping it would reclaim, plus a
 * live KV-fill bar per server while a run streams. Presentational only —
 * `cf-*` design tokens, no hardcoded colors.
 *
 * Live KV reuses the app-wide `/api/pressure` feed (kvReadings) rather than a
 * second poller: each reading carries { port, names, usage, slots_busy,
 * slots_total }. A group matches the reading whose `names` overlap its agents.
 *
 * Props:
 *  - risk: computeRiskEstimate() result. Uses `groups` (each carrying weightGb,
 *    kvGb, reclaimGb, modelLabel, engine, parallel, agents), plus totalRamGb
 *    and ramTotalGb for the header projection.
 *  - kvReadings: useKvPoller() readings array (per-port live KV usage).
 */

const gb = (n) => `${(Number(n) || 0).toFixed(1)}G`;

// Find the live reading for a group by intersecting agent names.
function readingFor(group, kvReadings) {
  if (!Array.isArray(kvReadings)) return null;
  const agents = group.agents || [];
  return kvReadings.find((r) => (r.names || []).some((n) => agents.includes(n))) || null;
}

// Effective KV GB: prefer the deployed server's ACTUAL allocated cache
// (reading.kv_total tokens — already reflects the real --parallel and folding)
// over the gate's agent-count projection. Reuses the estimator's own per-token
// rate (g.kvGb / g.rawCtx) so units stay consistent; falls back to the
// projection pre-launch or when kv_total is unavailable (e.g. MLX).
function effectiveKvGb(g, reading) {
  if (reading && reading.kv_total > 0 && g.rawCtx > 0) {
    const rateGbPerTok = g.kvGb / g.rawCtx;
    return reading.kv_total * rateGbPerTok;
  }
  return g.kvGb;
}

function LiveKv({ reading }) {
  const pct = reading ? usagePct(reading) : null; // null = unknown (MLX/down)
  if (pct == null) {
    return <span className="cf-mem__na" title="No live KV — MLX/vLLM or server unreachable">n/a</span>;
  }
  const clamped = Math.max(0, Math.min(100, pct));
  const hot = clamped >= 60;
  const busy = reading.slots_busy, tot = reading.slots_total;
  return (
    <div className="cf-mem__kv" title={reading.kv_total ? `${reading.kv_used} / ${reading.kv_total} tok in cache` : undefined}>
      <div className="cf-mem__bar">
        <div className={`cf-mem__barfill${hot ? ' cf-mem__barfill--hot' : ''}`}
          style={{ width: `${clamped}%` }} />
      </div>
      <span className="cf-mem__kvlabel">
        {clamped}%{busy != null && tot != null && <> · {busy}/{tot}</>}
      </span>
    </div>
  );
}

export default function CoordinatorMemoryPanel({ risk, kvReadings = [] }) {
  const groups = risk && Array.isArray(risk.groups) ? risk.groups : [];
  if (groups.length === 0) return null;

  // Most-reclaimable first — that's the actionable order on a tight host.
  const rows = [...groups].sort((a, b) => b.reclaimGb - a.reclaimGb);
  // Unverified = the fallback tier, not this machine: no budget, no headroom.
  const known = risk.budgetVerified !== false;
  // With a GPU limit (Mac: Metal working set) the budget is that limit, and the
  // projection is what the GPU must hold; otherwise total RAM vs the full projection.
  const gpu = known && Number.isFinite(risk.gpuLimitGb) && Number.isFinite(risk.gpuUseGb);
  const projectedGb = gpu ? risk.gpuUseGb : risk.totalRamGb;
  const headroom = gpu ? risk.gpuLimitGb - risk.gpuUseGb
    : known && risk.ramTotalGb != null && risk.totalRamGb != null
      ? risk.ramTotalGb - risk.totalRamGb : null;
  const budgetText = !known ? 'budget unknown'
    : gpu ? `GPU limit ${risk.gpuLimitGb.toFixed(0)} GB${risk.gpuLimitSource ? ` (${risk.gpuLimitSource})` : ''} of ${risk.ramTotalGb.toFixed(0)} GB`
      : `budget ${risk.ramTotalGb.toFixed(0)} GB`;

  return (
    <section className="cf-mem" aria-label="Per-model memory cost and reclaim">
      <div className="cf-mem__head">
        <h3 className="cf-mem__title">Memory by model group</h3>
        {risk.totalRamGb != null && (
          <span className="cf-mem__proj">
            ~{projectedGb.toFixed(1)} GB projected · {budgetText}
            {headroom != null && <> · ~{headroom.toFixed(1)} GB headroom</>}
          </span>
        )}
      </div>

      <div className="cf-risk__tablewrap">
        <table className="cf-risk__table cf-mem__table">
          <thead>
            <tr>
              <th scope="col">Group</th>
              <th scope="col" className="cf-risk__num">Weights</th>
              <th scope="col" className="cf-risk__num">KV</th>
              <th scope="col" className="cf-risk__num">Drop frees</th>
              <th scope="col">Live KV</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => {
              const reading = readingFor(g, kvReadings);
              const kv = effectiveKvGb(g, reading);
              const live = reading && reading.kv_total > 0;
              return (
                <tr key={g.key}>
                  <td>
                    <strong>{g.modelLabel}</strong>{' '}
                    <span className="cf-risk__eng">[{g.engine}]</span>{' '}
                    <span className="cf-mem__count" title={live ? `${reading.slots_total} live slots` : 'projected slots (not deployed)'}>
                      ×{live ? reading.slots_total : g.parallel}
                    </span>
                  </td>
                  <td className="cf-risk__num">{gb(g.weightGb)}</td>
                  <td className="cf-risk__num" title={live ? 'actual allocated KV' : 'projected KV (not deployed)'}>
                    {kv.toFixed(2)}G{live ? '' : '*'}
                  </td>
                  <td className="cf-risk__num cf-mem__reclaim">~{gb(g.weightGb + kv)}</td>
                  <td><LiveKv reading={reading} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="cf-mem__note">
        Weights dominate on a tight host — the biggest wins come from dropping a group
        (frees its model’s weights), not lowering context. KV is the deployed server’s
        actual allocated cache (<span className="cf-mem__count">*</span> = projected, not yet
        deployed). “Drop frees” = weights + that group’s KV. Live KV is the running cache
        fill (n/a for MLX).
      </p>
    </section>
  );
}
