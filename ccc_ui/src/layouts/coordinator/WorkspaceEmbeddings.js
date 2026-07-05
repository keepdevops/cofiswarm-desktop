import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fetchEmbeddingProgress } from '../../api/observabilityApi';

// Deterministic stand-in progress for the offline demo (no live ingest), so
// the bars still render with varied fills. Real jobs override this.
const DEMO_JOBS = [
  { id: 'j1', collection: 'docs.handbook', model: 'nomic-embed-text', dim: 768, embedded: 1840, total: 1840, status: 'complete' },
  { id: 'j2', collection: 'code.cofiswarm', model: 'bge-large-en', dim: 1024, embedded: 612, total: 980, status: 'running', rate: 42 },
  { id: 'j3', collection: 'research.papers', model: 'nomic-embed-text', dim: 768, embedded: 128, total: 2400, status: 'running', rate: 31 },
  { id: 'j4', collection: 'tickets.support', model: 'bge-small-en', dim: 384, embedded: 0, total: 540, status: 'queued' },
];

// closed/complete = green, running = blue, queued = dim, error = red.
function statusColor(status) {
  if (status === 'error') return 'var(--kv-crit)';
  if (status === 'complete') return 'var(--kv-ok)';
  if (status === 'queued') return 'var(--color-text-dim)';
  return 'var(--cf-blue)';
}

function pctOf(job) {
  const total = Number(job.total) || 0;
  const done = Number(job.embedded) || 0;
  if (total <= 0) return job.status === 'complete' ? 100 : 0;
  return Math.min(100, Math.round((done / total) * 100));
}

/**
 * Workspace "Embeddings" tab — RAG embedding progress backed by pgvector.
 * Polls /api/rag/embeddings every 2s while online; each row shows a collection,
 * its embedding model + vector dimension, chunks embedded / total, and a
 * progress bar colored by job status. Falls back to a scripted demo when the
 * route is unreachable so the tab always renders.
 */
export default function WorkspaceEmbeddings({ online = false }) {
  const [jobs, setJobs] = useState(null);
  const [query, setQuery] = useState('');
  const timer = useRef(null);

  useEffect(() => {
    if (!online) return undefined;
    let cancelled = false;
    const poll = async () => {
      const live = await fetchEmbeddingProgress();
      if (!cancelled && live) setJobs(live);
    };
    poll();
    timer.current = setInterval(poll, 2000);
    return () => { cancelled = true; if (timer.current) clearInterval(timer.current); };
  }, [online]);

  const live = Array.isArray(jobs);
  const rows = live ? jobs : DEMO_JOBS;

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => (
    q ? rows.filter((j) => (
      `${j.collection} ${j.model || ''} ${j.status || ''}`.toLowerCase().includes(q)
    )) : rows
  ), [rows, q]);

  const totals = useMemo(() => {
    const embedded = rows.reduce((n, j) => n + (Number(j.embedded) || 0), 0);
    const total = rows.reduce((n, j) => n + (Number(j.total) || 0), 0);
    const running = rows.filter((j) => j.status === 'running').length;
    return { embedded, total, running, pct: total ? Math.round((embedded / total) * 100) : 0 };
  }, [rows]);

  return (
    <div className="cf-agents cf-embed">
      <div className="cf-agents__head">
        <div>
          <h2 className="cf-agents__title">RAG Embedding Progress</h2>
          <p className="cf-agents__sub">
            pgvector · {totals.embedded.toLocaleString()} / {totals.total.toLocaleString()} vectors
            {totals.running > 0 ? ` · ${totals.running} running` : ''}
            {!live && ' · demo'}
          </p>
        </div>
        <input
          className="cf-input cf-agents__search"
          placeholder="Search collections…"
          aria-label="Search embedding jobs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="cf-agents__list">
        {filtered.map((j) => {
          const pct = pctOf(j);
          return (
            <div className="cf-agentrow" key={j.id || j.collection}>
              <span className="cf-agentrow__avatar" aria-hidden="true">🧬</span>
              <div className="cf-agentrow__id">
                <span className="cf-agentrow__name">{j.collection}</span>
                <span className="cf-agentrow__desc">
                  {j.model || '—'}{j.dim ? ` · ${j.dim}d` : ''}
                  {j.status === 'running' && j.rate ? ` · ${j.rate}/s` : ''}
                </span>
              </div>
              <div className="cf-agentrow__model">
                <span className="cf-agentrow__key">CHUNKS</span>
                <span className="cf-agentrow__modelname">
                  {(Number(j.embedded) || 0).toLocaleString()} / {(Number(j.total) || 0).toLocaleString()}
                </span>
              </div>
              <div className="cf-agentrow__cache">
                <div className="cf-agentrow__cache-top">
                  <span className={`cf-pill cf-pill--${j.status || 'queued'}`}>{j.status || 'queued'}</span>
                  <span className="cf-agentrow__pct">{pct}%</span>
                </div>
                <div className="cf-bar">
                  <span className="cf-bar__fill" style={{ width: `${pct}%`, background: statusColor(j.status) }} />
                </div>
              </div>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <p className="cf-agents__empty">
            {q ? `No embedding jobs match “${query}”.` : 'No active embedding jobs.'}
          </p>
        )}
      </div>
    </div>
  );
}
