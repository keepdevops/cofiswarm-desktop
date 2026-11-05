import React, { useMemo, useState } from 'react';
import { shortName } from '../../components/SwarmConfig.helpers';
import { canApplyAutotune, planRowIds, REASON_MAP_NOT_IN } from './coordinatorAutotuneGate';

function rowAdvice(advice, name, currentModel, proposedModel) {
  const needles = [name, shortName(currentModel || ''), shortName(proposedModel || '')]
    .filter((n) => n && n.length > 1);
  return (advice || []).filter((line) => needles.some((n) => String(line).includes(n))).join(' ');
}

/**
 * Auto-tune plan as one row per Workspace agent that is in the plan.
 * Proposed cells edit that same plan; Remove drops the agent from the plan
 * only. Append offers roster agents that are not rows yet. Model choices are
 * the in-memory catalogue scan passed in as `models`.
 */
export default function WorkspaceAutotuneTable({
  agents = [], plan, models = [], mapReady = false,
  onChange, onDelete, onAppend, onApply,
}) {
  const [pick, setPick] = useState('');
  const tuned = useMemo(() => plan?.tuned || {}, [plan]);
  const from = plan?.from || {};
  const ids = planRowIds(plan);
  const rows = ids.map((id) => {
    const agent = agents.find((a) => a.id === id);
    const prior = from[id] || {};
    const change = tuned[id] || {};
    const name = prior.name || agent?.name || id;
    const currentModel = prior.model ?? agent?.model ?? '';
    const currentContext = prior.context ?? agent?.context ?? '';
    return {
      id, name, change, currentModel, currentContext,
      advice: rowAdvice(plan?.advice, name, currentModel, change.model || currentModel),
      error: plan?.errors?.[id] || '',
    };
  });
  const showContext = rows.some((r) => r.change.context != null);
  const showModel = rows.some((r) => r.change.model != null);
  const candidates = useMemo(
    () => agents.filter((a) => a && a.id && !tuned[a.id]),
    [agents, tuned],
  );
  const applyOn = canApplyAutotune(plan, mapReady);
  const reason = !applyOn ? (plan?.reason || (mapReady ? '' : REASON_MAP_NOT_IN)) : '';
  const controlsOff = !mapReady;

  return (
    <div className="cf-risk__tablewrap">
      <table className="cf-risk__table" aria-label="Auto-tune plan">
        <caption className="cf-risk__caption">
          {reason || `${rows.length} agent${rows.length === 1 ? '' : 's'} in the auto-tune plan`}
        </caption>
        <thead>
          <tr>
            <th scope="col">Agent</th>
            {showContext && <th scope="col">Current context</th>}
            {showContext && <th scope="col">Proposed context</th>}
            {showModel && <th scope="col">Current model</th>}
            {showModel && <th scope="col">Proposed model</th>}
            <th scope="col">Advice</th>
            <th scope="col">Plan</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              {showContext && <td className="cf-risk__num">{r.currentContext === '' ? '—' : r.currentContext}</td>}
              {showContext && (
                <td>
                  <input
                    className="cf-input"
                    aria-label={`Proposed context for ${r.name}`}
                    defaultValue={r.change.context ?? ''}
                    disabled={controlsOff}
                    onBlur={(e) => onChange?.(r.id, 'context', e.target.value)}
                  />
                </td>
              )}
              {showModel && <td>{r.currentModel ? shortName(String(r.currentModel)) : '—'}</td>}
              {showModel && (
                <td>
                  <select
                    className="cf-input"
                    aria-label={`Proposed model for ${r.name}`}
                    value={r.change.model || r.currentModel || ''}
                    disabled={controlsOff}
                    onChange={(e) => onChange?.(r.id, 'model', e.target.value)}
                  >
                    {(models || []).map((m) => (
                      <option key={m.path || m.name} value={m.path || m.name}>
                        {shortName(m.path || m.name || '')}
                      </option>
                    ))}
                  </select>
                </td>
              )}
              <td>
                {r.advice}
                {r.error && <span role="alert">{r.error}</span>}
              </td>
              <td>
                <button
                  type="button"
                  className="cf-btn cf-btn--ghost cf-btn--sm"
                  aria-label={`Remove ${r.name} from auto-tune plan`}
                  disabled={controlsOff}
                  onClick={() => onDelete?.(r.id)}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="cf-risk__actions">
        <select
          className="cf-input"
          aria-label="Add agent to auto-tune plan"
          value={pick}
          disabled={controlsOff || candidates.length === 0}
          onChange={(e) => setPick(e.target.value)}
        >
          <option value="">Add an agent…</option>
          {candidates.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button
          type="button"
          className="cf-btn cf-btn--ghost cf-btn--sm"
          disabled={controlsOff || !pick}
          onClick={() => { onAppend?.(pick); setPick(''); }}
        >
          Add to plan
        </button>
        <button
          type="button"
          className="cf-btn cf-btn--light cf-btn--sm"
          disabled={!applyOn}
          onClick={onApply}
        >
          Auto-tune to fit budget
        </button>
      </div>
    </div>
  );
}
