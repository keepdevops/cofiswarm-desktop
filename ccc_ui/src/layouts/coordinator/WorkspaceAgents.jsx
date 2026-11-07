import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { clearKvCache } from '../../api/swarmApi';
import { downloadBlob } from '../../utils/codeSave';
import { cacheInfo, barColor, summarizeCaches, buildCacheSnapshot } from './workspaceCache';
import {
  historyForAgent, mergePortHistories, portsForBackend, throughputLabel,
} from './metricHistory';
import MetricChart from './MetricChart';

const CLEAR_LABEL = {
  idle: '🧹 Clear KV cache', clearing: 'Clearing…', cleared: 'Cleared ✓', failed: 'Failed — retry',
};

// A small chevron button that toggles a chart open/closed. Keyboard-accessible
// and labelled so the running-history graph is never a silent affordance.
function ExpandBtn({ open, onClick, controls, label }) {
  return (
    <button
      type="button"
      className="cf-chart-toggle"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
      title={open ? 'Hide history graph' : 'Show history graph'}
    >
      <span aria-hidden="true">{open ? '▾' : '▸'}</span> {label}
    </button>
  );
}

// Persistent per-backend cache visual (KV / MLX / vLLM) kept up above the list,
// so the three cache families are always in view even when a family is idle.
// Each card expands to a per-engine running-history chart (cache % + throughput).
function CacheSummary({ summary, kvReadings, kvHistory, isOpen, onToggle }) {
  return (
    <div className="cf-cachesum" role="group" aria-label="Cache usage by backend">
      {summary.map((s) => {
        const id = `engine-${s.backend}`;
        const open = isOpen(id);
        return (
          <div className="cf-cachesum__card" key={s.backend}>
            <div className="cf-cachesum__top">
              <span className="cf-cachesum__label">{s.label}</span>
              <span className="cf-cachesum__pct">{s.live ? `${s.avgPct}%` : '—'}</span>
            </div>
            <div className="cf-bar">
              <span className="cf-bar__fill" style={{ width: `${s.avgPct}%`, background: barColor(s.maxPct) }} />
            </div>
            <div className="cf-cachesum__meta">
              {s.count} agent{s.count === 1 ? '' : 's'}
              {s.live && ` · peak ${s.maxPct}%`}
              {s.count > 0 && !s.live && ' · no live reading'}
            </div>
            <ExpandBtn open={open} onClick={() => onToggle(id)} controls={id} label="History" />
            {open && (
              <div className="cf-chart-wrap" id={id}>
                <MetricChart
                  samples={mergePortHistories(kvHistory, portsForBackend(kvReadings, s.backend))}
                  tpsLabel={throughputLabel(s.backend)}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Workspace "Agents" tab — Active Agents with per-agent, real-time cache usage.
 * A pinned CacheSummary keeps a KV / MLX / vLLM visual up top; each row shows an
 * agent, its model, and a colored cache bar. The toolbar lets the user save a
 * snapshot to file or clear the KV cache. Fed live activeAgents + kvReadings.
 */
export default function WorkspaceAgents({ roster, kvReadings = [], kvHistory = new Map() }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  // Which per-agent / per-engine history charts are expanded (ids in a Set).
  // Engine history charts start open — they are the tab's graphs; per-agent
  // charts stay behind their toggle so a long roster is not a wall of charts.
  const [openIds, setOpenIds] = useState(() => new Set(['engine-kv', 'engine-mlx', 'engine-vllm']));
  const toggleOpen = useCallback((id) => setOpenIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const isOpen = useCallback((id) => openIds.has(id), [openIds]);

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
      `${a.name} ${a.model || a.engine || ''} ${a.description || ''} ${a.role || ''}`.toLowerCase().includes(q)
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

      <CacheSummary
        summary={summary}
        kvReadings={kvReadings}
        kvHistory={kvHistory}
        isOpen={isOpen}
        onToggle={toggleOpen}
      />

      <div className="cf-agents__list">
        {filtered.map((a) => {
          const { label, pct, backend, live } = cacheInfo(a, kvReadings);
          const id = `agent-${a.id || a.name}`;
          const open = isOpen(id);
          return (
            <div className="cf-agentrow" key={a.id || a.name}>
              <div className="cf-agentrow__id">
                <span className="cf-agentrow__name">{a.name}</span>
                <span className="cf-agentrow__desc">{a.description || a.role || ''}</span>
                <ExpandBtn open={open} onClick={() => toggleOpen(id)} controls={id} label="History" />
              </div>
              <div className="cf-agentrow__model">
                <span className="cf-agentrow__key">MODEL</span>
                <span className="cf-agentrow__modelname">{a.model || a.engine || '—'}</span>
              </div>
              <div className="cf-agentrow__cache">
                <div className="cf-agentrow__cache-top">
                  <span className="cf-agentrow__key">{label}</span>
                  <span className="cf-agentrow__pct">{live ? `${pct}%` : '—'}</span>
                </div>
                <div className="cf-bar">
                  <span className="cf-bar__fill" style={{ width: `${pct}%`, background: barColor(pct) }} />
                </div>
              </div>
              {open && (
                <div className="cf-chart-wrap cf-agentrow__chart" id={id}>
                  <MetricChart
                    samples={historyForAgent(kvHistory, a, kvReadings)}
                    tpsLabel={throughputLabel(backend)}
                  />
                </div>
              )}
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
