import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { clearKvCache } from '../../api/swarmApi';
import { downloadBlob } from '../../utils/codeSave';
import { cacheInfo, barColor, summarizeCaches, buildCacheSnapshot } from './workspaceCache';

const CLEAR_LABEL = {
  idle: '🧹 Clear KV cache', clearing: 'Clearing…', cleared: 'Cleared ✓', failed: 'Failed — retry',
};

// Persistent per-backend cache visual (KV / MLX / vLLM) kept up above the list,
// so the three cache families are always in view even when a family is idle.
function CacheSummary({ summary }) {
  return (
    <div className="cf-cachesum" role="group" aria-label="Cache usage by backend">
      {summary.map((s) => (
        <div className="cf-cachesum__card" key={s.backend}>
          <div className="cf-cachesum__top">
            <span className="cf-cachesum__label">{s.label}</span>
            <span className="cf-cachesum__pct">{s.avgPct}%</span>
          </div>
          <div className="cf-bar">
            <span className="cf-bar__fill" style={{ width: `${s.avgPct}%`, background: barColor(s.maxPct) }} />
          </div>
          <div className="cf-cachesum__meta">
            {s.count} agent{s.count === 1 ? '' : 's'}
            {s.count > 0 && ` · peak ${s.maxPct}%`}
            {s.count > 0 && !s.live && ' · demo'}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Workspace "Agents" tab — Active Agents with per-agent, real-time cache usage.
 * A pinned CacheSummary keeps a KV / MLX / vLLM visual up top; each row shows an
 * agent, its model, and a colored cache bar. The toolbar lets the user save a
 * snapshot to file or clear the KV cache. Fed live activeAgents + kvReadings.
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

  const summary = useMemo(() => summarizeCaches(roster, kvReadings), [roster, kvReadings]);

  // Save the current cache state (summary + per-agent readings) to a JSON file.
  const [saveErr, setSaveErr] = useState(false);
  const onSaveSnapshot = useCallback(() => {
    try {
      const { blob, filename } = buildCacheSnapshot(roster, kvReadings, new Date());
      downloadBlob(blob, filename);
      setSaveErr(false);
    } catch (err) {
      console.error('WorkspaceAgents: save cache snapshot failed:', err);
      setSaveErr(true);
    }
  }, [roster, kvReadings]);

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
            className={`cf-btn cf-btn--ghost cf-btn--sm${saveErr ? ' cf-agents__clear--err' : ''}`}
            onClick={onSaveSnapshot}
            title="Download a JSON snapshot of the current cache usage"
          >
            {saveErr ? 'Save failed — retry' : '💾 Save to file'}
          </button>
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

      <CacheSummary summary={summary} />

      <div className="cf-agents__list">
        {filtered.map((a) => {
          const { label, pct } = cacheInfo(a, kvReadings);
          return (
            <div className="cf-agentrow" key={a.id || a.name}>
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
