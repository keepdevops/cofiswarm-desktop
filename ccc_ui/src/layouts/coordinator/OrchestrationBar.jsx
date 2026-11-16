import React, { useState, useEffect, useMemo, useCallback } from 'react';

/**
 * Workspace "Orchestration" row: switch the active mode (built-in, graph, or a
 * Python orchestrate mode) and, for the Python modes that take named roles,
 * pick which live agent plays each role. Before this the UI had no way to reach
 * a Python mode, and critic_debate / speculative / tree_of_thought always ran
 * on roster order.
 *
 * The select is controlled by `activeMode`: a switch only shows once the parent
 * confirms it, so a failed switch leaves the real mode on screen plus an alert.
 * Role choices are kept per mode for the session (not persisted). The chosen
 * params are reported through `onParamsChange` and sent with the next prompt as
 * `modeParams`; with no live agents nothing is sent and the backend falls back
 * to roster order (orchestration/modes/_helpers/roles.py).
 */
export const ROLE_KEYS = {
  critic_debate: [['generator', 'Generator'], ['critic', 'Critic']],
  speculative: [['drafter', 'Drafter'], ['verifier', 'Verifier']],
  tree_of_thought: [['generator', 'Generator'], ['scorer', 'Scorer']],
};

const agentName = (a) => (typeof a === 'string' ? a : a?.name);
// Stable fallback so a mode without roles doesn't re-run the params memo every render.
const NO_ROLES = [];

/** Submit options for the picked roles: `{ modeParams }`, or `{}` when none apply. */
export const modeParamsOpts = (params) =>
  (params && Object.keys(params).length ? { modeParams: params } : {});

export default function OrchestrationBar({
  modes = [], activeMode = null, activeAgents = [], onModeChange, onParamsChange,
}) {
  const [chosen, setChosen] = useState({});     // { [mode]: { [roleKey]: agent } }
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState(null);

  const names = useMemo(() => activeAgents.map(agentName).filter(Boolean), [activeAgents]);
  const roles = ROLE_KEYS[activeMode] || NO_ROLES;

  // Effective roles: the user's pick when that agent is still live, otherwise
  // roster order (first, second — or first again on a one-agent roster).
  const params = useMemo(() => {
    if (!roles.length || !names.length) return {};
    const picks = chosen[activeMode] || {};
    return Object.fromEntries(roles.map(([key], i) => {
      const fallback = names[Math.min(i, names.length - 1)];
      return [key, names.includes(picks[key]) ? picks[key] : fallback];
    }));
  }, [roles, names, chosen, activeMode]);

  const paramsKey = JSON.stringify(params);
  useEffect(() => { onParamsChange?.(params); }, [paramsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickMode = useCallback(async (e) => {
    const next = e.target.value;
    if (!next || next === activeMode || !onModeChange) return;
    setSwitching(true);
    setSwitchError(null);
    try {
      const ok = await onModeChange(next);
      if (ok === false) {
        console.error(`OrchestrationBar: switching to ${next} failed`);
        setSwitchError(`Couldn't switch to ${next} — still on ${activeMode}. See the console for details.`);
      }
    } catch (err) {
      console.error(`OrchestrationBar: switching to ${next} threw:`, err);
      setSwitchError(`Couldn't switch to ${next} — ${err.message || 'unexpected error'}.`);
    } finally {
      setSwitching(false);
    }
  }, [activeMode, onModeChange]);

  const pickRole = (key) => (e) => {
    const value = e.target.value;
    setChosen((c) => ({ ...c, [activeMode]: { ...(c[activeMode] || {}), [key]: value } }));
  };

  return (
    <div className="cf-orch">
      <label className="cf-orch__field">
        <span>Mode</span>
        <select aria-label="Orchestration mode" value={activeMode || ''}
          onChange={pickMode} disabled={switching || !onModeChange}>
          {!activeMode && <option value="">—</option>}
          {modes.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select>
      </label>
      {roles.map(([key, label]) => (
        <label key={key} className="cf-orch__field">
          <span>{label}</span>
          <select aria-label={label} value={params[key] || ''} onChange={pickRole(key)}
            disabled={!names.length}>
            {!names.length && <option value="">no live agents</option>}
            {names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      ))}
      {/* Allowed (a one-agent roster needs it), but the second role is a check on
          the first, so say when one agent would be checking itself. */}
      {roles.length === 2 && params[roles[0][0]] && params[roles[0][0]] === params[roles[1][0]] && (
        <span role="note" className="cf-orch__note">
          {params[roles[0][0]]} plays both roles, so it reviews its own work.
        </span>
      )}
      {switchError && <span role="alert" className="cf-orch__error">{switchError}</span>}
    </div>
  );
}
