import React from 'react';
import { REASON_MAP_NOT_IN } from './coordinatorAutotuneGate';

/**
 * Risk Advisor — surfaces WHY a wizard launch is elevated for projected memory
 * (OOM) risk and offers concrete remedies: a one-click "Auto-tune contexts to
 * fit" action plus written suggestions. Renders nothing when the band is LOW,
 * unknown, or the proxy is offline. Presentational only — `cf-*` design tokens,
 * no swarm-* CSS. The band and every number are the proxy's; nothing is computed.
 *
 * Props:
 *  - budget: the proxy's `budget` for the roster (ConfigureBudget; null = none).
 *  - offline: the proxy could not be reached, so any budget is not shown.
 *  - refused / error: the proxy already refused this roster on memory (and why).
 *  - loading: a newer plan is in flight; the band is kept but marked "updating".
 *  - autotune: proxy POST /api/configure/autotune, mapped for the table.
 *  - tunedPlan: sticky snapshot of the last non-empty tune plan, so the table
 *    stays up after applying (which drops risk to LOW). Same shape as autotune.
 *  - onAutotune: apply the tuned contexts. onRestore: revert to defaults.
 */

// The per-group Context → Tuned table. Shared by the active-risk view (proposed
// plan) and the resolved view (what was applied), so both render identically.
function TuneTable({ plan }) {
  if (!plan || (plan.perGroupChanges || []).length === 0) return null;
  // A weight-bound roster is fitted by swapping models, not just contexts. The
  // Model column only appears when that happened, so the ordinary context-only
  // plan reads exactly as before — but a swap can never be applied unseen.
  const swaps = plan.perGroupChanges.filter((c) => c.toModel).length;
  return (
    <div className="cf-risk__tablewrap">
      <table className="cf-risk__table">
        <caption className="cf-risk__caption">
          {plan.fromProxy
            ? `Auto-tune adjusts ${plan.perGroupChanges.length} group${plan.perGroupChanges.length > 1 ? 's' : ''} to the context the proxy will run (~${plan.afterGb.toFixed(1)} GB projected).`
            : <>
              Auto-tune adjusts {plan.perGroupChanges.length} group
              {plan.perGroupChanges.length > 1 ? 's' : ''}
              {swaps > 0 && ` (${swaps} moved to a smaller model)`}, landing at
              {' '}~{plan.afterGb.toFixed(1)} GB (UI estimate).
            </>}
        </caption>
        <thead>
          <tr>
            <th scope="col">Group</th>
            {swaps > 0 && <th scope="col">Model</th>}
            <th scope="col" className="cf-risk__num">Context</th>
            <th scope="col" className="cf-risk__num">Tuned</th>
          </tr>
        </thead>
        <tbody>
          {plan.perGroupChanges.map((c) => (
            <tr key={c.modelLabel}>
              <td>{c.toModel || c.modelLabel}</td>
              {swaps > 0 && (
                <td>{c.toModel ? `${c.fromModel} → ${c.toModel}` : '—'}</td>
              )}
              <td className="cf-risk__num">{c.fromCtx}</td>
              <td className="cf-risk__num">{c.toCtx}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const BAND_LABEL = { high: 'HIGH', medium: 'MEDIUM' };
const projection = (b) => `~${b.projected_gb.toFixed(1)} GB projected · budget ${b.budget_gb.toFixed(0)} GB`;

// The groups driving the band: the tight pool's, else every group.
const drivers = (b) => {
  const tight = b.groups.filter((g) => g.pool === b.tight_pool);
  return tight.length > 0 ? tight : b.groups;
};

export default function RiskAdvisor({ budget, offline = false, refused = false, error = null, loading = false, autotune, tunedPlan, onAutotune, onRestore }) {
  // Only a budget measured on this host speaks: an unknown host has no band.
  const risk = !offline && budget && budget.host_known ? budget : null;
  const bandActive = risk && risk.band !== 'low';
  const stickyPlan = tunedPlan && (tunedPlan.perGroupChanges || []).length > 0 ? tunedPlan : null;

  // Risk has cleared (roster fits) but a tune was applied — keep the table up in
  // a resolved state instead of collapsing the whole advisor away.
  if (!bandActive) {
    if (!stickyPlan) return null;
    return (
      <section className="cf-risk cf-risk--ok" aria-label="Auto-tune result">
        <div className="cf-risk__head">
          <span className="cf-risk__badge cf-risk__badge--ok">Fits budget</span>
          {risk && <span className="cf-risk__proj">{projection(risk)}</span>}
        </div>
        <p className="cf-risk__lede">
          Auto-tune applied —{' '}
          {(stickyPlan.modelSwapCount || 0) > 0
            ? 'contexts lowered and heavy groups moved to smaller models'
            : 'contexts lowered'} to fit the budget. Edit an agent to re-tune.
        </p>
        <TuneTable plan={stickyPlan} />
        <div className="cf-risk__actions">
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={onRestore}>
            ↺ Restore defaults
          </button>
        </div>
      </section>
    );
  }

  const bandId = risk.band;                  // 'high' | 'medium'
  const rows = drivers(risk);
  const canTune = autotune && autotune.feasible && !autotune.alreadyUnder
    && Object.keys(autotune.tuned || {}).length > 0;

  // Name the model swap in the button itself — "auto-tune" reads as a context
  // nudge, and changing which model an agent runs is a bigger commitment.
  const swapCount = autotune?.modelSwapCount || 0;
  const tuneLabel = swapCount > 0
    ? `Auto-tune to fit budget (swaps ${swapCount} model${swapCount > 1 ? 's' : ''})`
    : 'Auto-tune to fit budget';

  return (
    <section className={`cf-risk cf-risk--${bandId}`} aria-label="Memory risk advisor">
      <div className={`cf-risk__head${loading ? ' cf-mem--stale' : ''}`} aria-busy={loading ? 'true' : undefined}>
        <span className={`cf-risk__badge cf-risk__badge--${bandId}`}>{BAND_LABEL[bandId]}</span>
        <span className="cf-risk__proj">{projection(risk)}{loading && <span className="cf-mem__updating"> · updating…</span>}</span>
      </div>

      <p className="cf-risk__lede">
        {refused
          ? `Launch will refuse this roster: ${error}`
          : bandId === 'high'
          ? `Projected memory is ${risk.projected_gb.toFixed(1)} GB against a ${risk.budget_gb.toFixed(1)} GB budget${risk.tight_pool ? ` (${risk.tight_pool} is the tight pool)` : ''}. At Launch the proxy sizes context to fit, or refuses with a reason. The groups below drive the projection:`
          : 'Elevated memory pressure — watch for slowdowns. Suggestions below.'}
      </p>

      {rows.length > 0 && (
        <ul className="cf-risk__math">
          {rows.map((g) => (
            <li key={g.port} title={g.note || undefined}>
              <strong>{g.model || `port ${g.port}`}</strong>{' '}
              <span className="cf-risk__eng">[{g.backend || g.pool}]</span>
              {g.agents?.length > 0 && ` ${g.agents.join(', ')}`}
              {g.reserved
                ? ` — reserved ≈${g.weights_gb.toFixed(2)} GB`
                : ` — ctx ${g.ctx}${g.shrunk ? ` (requested ${g.requested_ctx})` : ''}, KV ≈${g.kv_gb.toFixed(2)} GB`}
            </li>
          ))}
        </ul>
      )}

      {canTune && <TuneTable plan={autotune} />}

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
        {!canTune && autotune && !autotune.feasible && autotune.reason !== REASON_MAP_NOT_IN && (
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
