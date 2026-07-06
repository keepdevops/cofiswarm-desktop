import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { clearKvCache } from '../../api/swarmApi';

const CLEAR_LABEL = {
  idle: '🧹 Clear KV cache', clearing: 'Clearing…', cleared: 'Cleared ✓', failed: 'Failed — retry',
};

// Deterministic stand-in cache % for the offline demo (no live readings), so
// the bars still render with varied colors. Real usage overrides this.
function demoPct(key) {
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) % 1000;
  return 12 + (h % 80); // 12..91
}

// Match an agent to its KV-pressure reading (readings are per-port and carry a
// `names` list of the agents on that port; some agents also carry `.port`).
function cacheInfo(agent, kvReadings) {
  const reading = kvReadings.find((r) => (r.names || []).includes(agent.name))
    || (agent.port != null ? kvReadings.find((r) => r.port === agent.port) : null)
    || null;
  const backend = String(agent.backend || agent.engine || reading?.backend || 'llama').toLowerCase();
  const label = backend === 'mlx' ? 'MLX CACHE' : (backend === 'vllm' ? 'vLLM CACHE' : 'KV CACHE');
  const live = !!reading && Number.isFinite(reading.usage);
  const pct = live ? Math.round(reading.usage * 100) : demoPct(agent.name || agent.id || '');
  return { label, pct, live };
}

// Mockup thresholds: green < 50, amber 50–69, red ≥ 70.
function barColor(pct) {
  if (pct >= 70) return 'var(--kv-crit)';
  if (pct >= 50) return 'var(--kv-warn)';
  return 'var(--kv-ok)';
}

/**
 * Workspace "Agents" tab — Active Agents with per-agent, real-time cache usage.
 * Each row shows the agent, its model, and a colored cache bar labelled by
 * backend (KV / MLX / vLLM). Fed live activeAgents + kvReadings from the app;
 * a searchable list filters by name / model / role.
 */
export default function WorkspaceAgents({ roster, kvReadings = [] }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  // Clear KV cache across all servers (POST /api/clear-cache), with explicit
  // clearing/success/error feedback so the async action is never silent.
  const [clearState, setClearState] = useState('idle');
  const timerRef = useRef(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const onClearCache = useCallback(async () => {
    setClearState('clearing');
    try {
      await clearKvCache();
      setClearState('cleared');
    } catch (err) {
      console.error('WorkspaceAgents: clear KV cache failed:', err);
      setClearState('failed');
    } finally {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setClearState('idle'), 2500);
    }
  }, []);
  const filtered = useMemo(() => (
    q ? roster.filter((a) => (
      `${a.name} ${a.model || a.engine || ''} ${a.role || a.description || ''}`.toLowerCase().includes(q)
    )) : roster
  ), [roster, q]);

  return (
    <div className="cf-agents">
      <div className="cf-agents__head">
        <div>
          <h2 className="cf-agents__title">Active Agents</h2>
          <p className="cf-agents__sub">Real-time cache usage</p>
        </div>
        <div className="cf-agents__actions">
          <input
            className="cf-input cf-agents__search"
            placeholder="Search agents…"
            aria-label="Search agents"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className={`cf-btn cf-btn--ghost cf-btn--sm${clearState === 'failed' ? ' cf-agents__clear--err' : ''}`}
            onClick={onClearCache}
            disabled={clearState === 'clearing'}
            title="Free KV cache slots across all servers"
          >
            {CLEAR_LABEL[clearState]}
          </button>
        </div>
      </div>

      <div className="cf-agents__list">
        {filtered.map((a) => {
          const { label, pct } = cacheInfo(a, kvReadings);
          return (
            <div className="cf-agentrow" key={a.id || a.name}>
              <span className="cf-agentrow__avatar" aria-hidden="true">☕</span>
              <div className="cf-agentrow__id">
                <span className="cf-agentrow__name">{a.name}</span>
                <span className="cf-agentrow__desc">{a.role || a.description || ''}</span>
              </div>
              <div className="cf-agentrow__model">
                <span className="cf-agentrow__key">MODEL</span>
                <span className="cf-agentrow__modelname">{a.model || a.engine || '—'}</span>
              </div>
              <div className="cf-agentrow__cache">
                <div className="cf-agentrow__cache-top">
                  <span className="cf-agentrow__key">{label}</span>
                  <span className="cf-agentrow__pct">{pct}%</span>
                </div>
                <div className="cf-bar">
                  <span className="cf-bar__fill" style={{ width: `${pct}%`, background: barColor(pct) }} />
                </div>
              </div>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <p className="cf-agents__empty">No agents match “{query}”.</p>
        )}
      </div>
    </div>
  );
}
