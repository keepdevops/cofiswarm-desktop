import React from 'react';
import { HitRow } from './RagHitRow';

function RagSources({ rag }) {
  if (!rag || typeof rag !== 'object') return null;
  if (!rag.requested) return null;

  const hits = Array.isArray(rag.hits) ? rag.hits : [];
  const used = !!rag.used;
  const reason = typeof rag.reason === 'string' ? rag.reason : '';
  const scoped = Array.isArray(rag.scoped_sources) ? rag.scoped_sources : [];

  return (
    <section
      className="final-answer-panel"
      style={{ marginTop: '0.75rem' }}
      aria-label="RAG sources"
    >
      <header className="final-answer-panel__header">
        <span className="final-answer-panel__label">
          RAG SOURCES{hits.length > 0 ? ` (${hits.length})` : ''}
        </span>
        {scoped.length > 0 && (
          <span
            aria-label={`Retrieval scoped to ${scoped.length} document(s)`}
            title={scoped.join('\n')}
            style={{
              marginLeft: '0.5rem',
              padding: '0.05rem 0.4rem',
              borderRadius: '999px',
              fontSize: '0.72rem',
              background: 'rgba(88,166,255,0.15)',
              border: '1px solid #58a6ff',
              color: '#58a6ff',
            }}
          >
            ⦿ scoped to {scoped.length} doc{scoped.length === 1 ? '' : 's'}
          </span>
        )}
      </header>
      {!used && (
        <div style={{ padding: '0.5rem 0.75rem', opacity: 0.8 }}>
          No context retrieved{reason ? `: ${reason}` : '.'}
        </div>
      )}
      {used && hits.length > 0 && (
        <details open style={{ padding: '0.5rem 0.75rem' }}>
          <summary style={{ cursor: 'pointer', userSelect: 'none' }}>
            top_k={rag.top_k ?? '—'} · min_score={rag.min_score ?? '—'} · click row to preview chunk
          </summary>
          <table style={{
            width: '100%',
            marginTop: '0.5rem',
            borderCollapse: 'collapse',
            fontSize: '0.85rem',
          }}>
            <thead>
              <tr style={{ textAlign: 'left', opacity: 0.7 }}>
                <th style={{ padding: '0.2rem 0.4rem' }}>source</th>
                <th style={{ padding: '0.2rem 0.4rem' }}>chunk</th>
                <th style={{ padding: '0.2rem 0.4rem' }}>distance</th>
              </tr>
            </thead>
            <tbody>
              {hits.map((h, i) => <HitRow key={`${h.source_path}-${h.chunk_idx}-${i}`} h={h} i={i} />)}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

export default RagSources;
