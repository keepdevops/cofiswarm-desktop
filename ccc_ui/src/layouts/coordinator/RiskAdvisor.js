import React from 'react';

/**
 * Risk Advisor — surfaces WHY a wizard launch is blocked (or elevated) for
 * projected memory (OOM) risk and offers concrete remedies: a one-click
 * "Auto-tune contexts to fit" action plus written suggestions. Renders nothing
 * when risk is LOW. Presentational only — `cf-*` design tokens, no swarm-* CSS.
 *
 * Props:
 *  - risk: computeRiskEstimate() result ({ band, totalRamGb, ramTotalGb,
 *    blockedGroups, warnGroups, groups }).
 *  - autotune: autotuneContexts() result ({ feasible, alreadyUnder, afterGb,
 *    perGroupChanges, advice }).
 *  - onAutotune: apply the tuned contexts. onRestore: revert to defaults.
 */
export default function RiskAdvisor({ risk, autotune, onAutotune, onRestore }) {
  if (!risk || !risk.band || risk.band.id === 'low') return null;

  const bandId = risk.band.id;               // 'high' | 'medium'
  const blocked = (risk.blockedGroups || []).length > 0;
  // Show KV math for the groups driving the risk (blocked first, else warn).
  const rows = blocked ? risk.blockedGroups : (risk.warnGroups || []);
  const canTune = autotune && autotune.feasible && !autotune.alreadyUnder
    && Object.keys(autotune.tuned || {}).length > 0;

  const tuneLabel = 'Auto-tune to fit budget';

  return (
    <section className={`cf-risk cf-risk--${bandId}`} aria-label="Memory risk advisor">
      <div className="cf-risk__head">
        <span className={`cf-risk__badge cf-risk__badge--${bandId}`}>{risk.band.label}</span>
        <span className="cf-risk__proj">
          ~{risk.totalRamGb.toFixed(1)} GB projected · budget {risk.ramTotalGb.toFixed(0)} GB
        </span>
      </div>

      <p className="cf-risk__lede">
        {blocked
          ? 'Launch is blocked — projected memory exceeds the safe budget. The groups below drive it:'
          : 'Elevated memory pressure — watch for slowdowns. Suggestions below.'}
      </p>

      {rows.length > 0 && (
        <ul className="cf-risk__math">
          {rows.map((g) => (
            <li key={g.key}>
              <strong>{g.modelLabel}</strong> <span className="cf-risk__eng">[{g.engine}]</span>
              {' — '}ctx {g.perAgentCtx} × {g.parallel} = {g.rawCtx} tok, KV ≈{g.kvGb.toFixed(2)} GB
            </li>
          ))}
        </ul>
      )}

      {canTune && autotune.perGroupChanges.length > 0 && (
        <div className="cf-risk__tablewrap">
          <table className="cf-risk__table">
            <caption className="cf-risk__caption">
              Auto-tune adjusts {autotune.perGroupChanges.length} group
              {autotune.perGroupChanges.length > 1 ? 's' : ''}, landing at
              {' '}~{autotune.afterGb.toFixed(1)} GB.
            </caption>
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col" className="cf-risk__num">Context</th>
                <th scope="col" className="cf-risk__num">Tuned</th>
              </tr>
            </thead>
            <tbody>
              {autotune.perGroupChanges.map((c) => (
                <tr key={c.modelLabel}>
                  <td>{c.modelLabel}</td>
                  <td className="cf-risk__num">{c.fromCtx}</td>
                  <td className="cf-risk__num">{c.toCtx}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {((autotune?.advice || []).length > 0
        || (!canTune && !(autotune?.advice || []).length)) && (
        <ul className="cf-risk__list">
          {(autotune?.advice || []).map((line, i) => <li key={i}>{line}</li>)}
          {!canTune && !(autotune?.advice || []).length && (
            <li>Lower per-agent Context on the heavy groups (Edit Agent), or remove agents.</li>
          )}
        </ul>
      )}

      <div className="cf-risk__actions">
        {canTune && (
          <button type="button" className="cf-btn cf-btn--light cf-btn--sm" onClick={onAutotune}>
            ⚡ {tuneLabel}
          </button>
        )}
        {!canTune && autotune && !autotune.feasible && (
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled
            title="Context tuning alone can't fit this roster — reduce agents or model size">
            Auto-tune unavailable
          </button>
        )}
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={onRestore}>
          ↺ Restore defaults
        </button>
      </div>
    </section>
  );
}
