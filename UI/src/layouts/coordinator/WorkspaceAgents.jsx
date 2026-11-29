import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { clearKvCache } from '../../api/client';
import { downloadBlob } from '../../utils/codeSave';
import { cacheInfo, barColor, summarizeCaches, buildCacheSnapshot } from './workspaceCache';
import {
  historyForAgent, mergePortHistories, portsForBackend, throughputLabel,
} from './metricHistory';
import MetricChart from './MetricChart';
import MemRollup from './MemRollup';

const CLEAR_LABEL = {
  idle: '🧹 Clear KV cache', clearing: 'Clearing…', cleared: 'Cleared ✓', failed: 'Failed — retry',
};

// One line per cache family, the same shape as the memory and KV rollups:
// name on the left, the reading on the right. The bar and history stay inside.
function cacheLine(s) {
  if (s.embedder) {
    return s.figure === '0 MB'
      ? `${s.figure} · embedder · not loaded`
      : `${s.figure} · embedder · ${s.avgPct}% of GPU`;
  }
  const agents = `${s.count} agent${s.count === 1 ? '' : 's'}`;
  if (!s.live) return s.count > 0 ? `${s.figure} · ${agents} · no live reading` : `${s.figure} · ${agents}`;
  return `${s.figure} · ${agents} · peak ${s.maxPct}%`;
}

function CacheSummary({ summary, kvReadings, kvHistory }) {
  return (
    <div className="cf-cachesum" role="group" aria-label="Cache usage by backend">
      {summary.map((s) => (
        <MemRollup key={s.backend} className="cf-cachesum__roll" title={s.label}
          titleAs="span" summary={cacheLine(s)}>
          <div className="cf-bar">
            <span className="cf-bar__fill" style={{ width: `${s.avgPct}%`, background: barColor(s.maxPct) }} />
          </div>
          <div className="cf-chart-wrap" id={`engine-${s.backend}`}>
            <MetricChart
              samples={mergePortHistories(kvHistory, portsForBackend(kvReadings, s.backend))}
              tpsLabel={throughputLabel(s.backend)}
            />
          </div>
        </MemRollup>
      ))}
    </div>
  );
}

function AgentRow({ agent, rowId, open, onToggle, kvReadings, kvHistory }) {
  const { label, pct, backend, live } = cacheInfo(agent, kvReadings);
  const desc = agent.description || agent.role || '';
  return (
    <details className="cf-agentrow" open={open}>
      <summary className="cf-agentrow__summary" onClick={(e) => { e.preventDefault(); onToggle(rowId); }}>
        <span className="cf-agentrow__line">
          <span className="cf-agentrow__name">{agent.name}</span>
          <span className="cf-agentrow__modelname">{agent.model || agent.engine || '—'}</span>
          <span className="cf-agentrow__cache">
            <span className="cf-agentrow__cache-top">
              <span className="cf-agentrow__key">{label}</span>
              <span className="cf-agentrow__pct">{live ? `${pct}%` : '—'}</span>
            </span>
            <span className="cf-bar" aria-hidden="true">
              <span className="cf-bar__fill" style={{ width: `${pct}%`, background: barColor(pct) }} />
            </span>
          </span>
        </span>
      </summary>
      {open && (
        <div className="cf-agentrow__body" id={rowId}>
          {desc && <p className="cf-agentrow__desc">{desc}</p>}
          <div className="cf-chart-wrap cf-agentrow__chart">
            <MetricChart
              samples={historyForAgent(kvHistory, agent, kvReadings)}
              tpsLabel={throughputLabel(backend)}
            />
          </div>
        </div>
      )}
    </details>
  );
}

/**
 * Workspace "Agents" tab — Active Agents with per-agent, real-time cache usage.
 * A pinned CacheSummary keeps a KV / MLX / vLLM visual up top. Each agent is a
 * closed line (name, model, cache). Opening it shows the note and history.
 * The toolbar lets the user save a
 * snapshot to file or clear the KV cache. Fed live activeAgents + kvReadings.
 */
export default function WorkspaceAgents({ roster, kvReadings = [], kvHistory = new Map() }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  // Which agent rows are open. Cache lines keep their own closed state.
  const [openIds, setOpenIds] = useState(() => new Set());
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

      <CacheSummary summary={summary} kvReadings={kvReadings} kvHistory={kvHistory} />

      <div className="cf-agents__list">
        {filtered.map((a) => {
          const id = `agent-${a.id || a.name}`;
          return (
            <AgentRow key={a.id || a.name} agent={a} rowId={id} open={isOpen(id)}
              onToggle={toggleOpen} kvReadings={kvReadings} kvHistory={kvHistory} />
          );
        })}
        {filtered.length === 0 && (
          <p className="cf-agents__empty">No agents match “{query}”.</p>
        )}
      </div>
    </div>
  );
}
