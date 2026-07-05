import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fetchCircuitState } from '../../api/observabilityApi';

// Offline demo state (no live coordinator), so the dashboard still renders.
const DEMO_BREAKERS = [
  { id: 'b1', name: 'architect', target: 'llama :8080', state: 'closed', failures: 0, threshold: 5, latencyMs: 120 },
  { id: 'b2', name: 'foreman', target: 'gemma-2b :8091', state: 'closed', failures: 1, threshold: 5, latencyMs: 88 },
  { id: 'b3', name: 'synthesizer', target: 'gemma-2-2b :8093', state: 'half-open', failures: 3, threshold: 5, latencyMs: 410 },
  { id: 'b4', name: 'rag-ingest', target: 'sidecar :8001', state: 'open', failures: 5, threshold: 5, latencyMs: 0, lastTripped: '2m ago' },
];
const DEMO_ALERTS = [
  { id: 'a1', severity: 'critical', source: 'rag-ingest', message: 'Circuit opened after 5 consecutive failures', ts: '2m ago' },
  { id: 'a2', severity: 'warning', source: 'synthesizer', message: 'Latency 410ms exceeds 300ms budget', ts: '4m ago' },
  { id: 'a3', severity: 'info', source: 'foreman', message: 'Recovered after transient timeout', ts: '11m ago' },
];

// closed = healthy (green), half-open = probing (amber), open = tripped (red).
function breakerColor(state) {
  if (state === 'open') return 'var(--kv-crit)';
  if (state === 'half-open') return 'var(--kv-warn)';
  return 'var(--kv-ok)';
}

/**
 * Workspace "Resilience" tab — Circuit Breaker & Alerts dashboard.
 * Polls /api/circuit-breakers every 2s while online. Top row is a summary of
 * breaker states; the grid lists each breaker (state, failure count vs
 * threshold, latency) and a feed of recent alerts by severity. Falls back to a
 * scripted demo when the route is unreachable so the tab always renders.
 */
export default function WorkspaceAlerts({ online = false }) {
  const [state, setState] = useState(null);
  const timer = useRef(null);

  useEffect(() => {
    if (!online) return undefined;
    let cancelled = false;
    const poll = async () => {
      const live = await fetchCircuitState();
      if (!cancelled && live) setState(live);
    };
    poll();
    timer.current = setInterval(poll, 2000);
    return () => { cancelled = true; if (timer.current) clearInterval(timer.current); };
  }, [online]);

  const live = !!state;
  const breakers = live ? state.breakers : DEMO_BREAKERS;
  const alerts = live ? state.alerts : DEMO_ALERTS;

  const summary = useMemo(() => ({
    closed: breakers.filter((b) => b.state === 'closed').length,
    half: breakers.filter((b) => b.state === 'half-open').length,
    open: breakers.filter((b) => b.state === 'open').length,
  }), [breakers]);

  return (
    <div className="cf-agents cf-alerts">
      <div className="cf-agents__head">
        <div>
          <h2 className="cf-agents__title">Circuit Breaker &amp; Alerts</h2>
          <p className="cf-agents__sub">
            {breakers.length} breakers · {alerts.length} alerts{!live && ' · demo'}
          </p>
        </div>
        <div className="cf-cbsummary">
          <span className="cf-cbstat cf-cbstat--ok">{summary.closed} closed</span>
          <span className="cf-cbstat cf-cbstat--warn">{summary.half} half-open</span>
          <span className="cf-cbstat cf-cbstat--crit">{summary.open} open</span>
        </div>
      </div>

      <div className="cf-agents__list">
        {breakers.map((b) => (
          <div className="cf-agentrow" key={b.id || b.name}>
            <span className="cf-agentrow__avatar" aria-hidden="true"
              style={{ color: breakerColor(b.state) }}>⏻</span>
            <div className="cf-agentrow__id">
              <span className="cf-agentrow__name">{b.name}</span>
              <span className="cf-agentrow__desc">{b.target || '—'}</span>
            </div>
            <div className="cf-agentrow__model">
              <span className="cf-agentrow__key">FAILURES</span>
              <span className="cf-agentrow__modelname">
                {(Number(b.failures) || 0)} / {(Number(b.threshold) || 0)}
                {b.lastTripped ? ` · tripped ${b.lastTripped}` : ''}
              </span>
            </div>
            <div className="cf-agentrow__cache">
              <div className="cf-agentrow__cache-top">
                <span className={`cf-pill cf-pill--${b.state || 'closed'}`}>{b.state || 'closed'}</span>
                <span className="cf-agentrow__pct">{Number.isFinite(b.latencyMs) ? `${b.latencyMs}ms` : '—'}</span>
              </div>
              <div className="cf-bar">
                <span className="cf-bar__fill"
                  style={{
                    width: `${Math.min(100, Math.round(((Number(b.failures) || 0) / (Number(b.threshold) || 1)) * 100))}%`,
                    background: breakerColor(b.state),
                  }} />
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="cf-alertfeed">
        <h3 className="cf-alertfeed__title">Recent Alerts</h3>
        {alerts.length === 0 && <p className="cf-agents__empty">No alerts.</p>}
        {alerts.map((a) => (
          <div className={`cf-alert cf-alert--${a.severity || 'info'}`} key={a.id || a.ts}>
            <span className="cf-alert__sev">{a.severity || 'info'}</span>
            <span className="cf-alert__msg">
              <strong>{a.source}</strong> — {a.message}
            </span>
            <span className="cf-alert__ts">{a.ts || ''}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
