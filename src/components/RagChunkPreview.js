import React, { useEffect, useRef, useState } from 'react';
import { ragIngestChunks } from '../api/swarmApi';

/**
 * Inline chunk-text viewer for a single indexed source. Fetches lazily when
 * mounted (i.e. when the parent row is expanded) and renders each chunk's
 * text. Read-only — content lives in pgvector via the ingest sidecar.
 */
export default function RagChunkPreview({ source, limit = 200 }) {
  const [chunks, setChunks] = useState(null);
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    setChunks(null);
    setError(null);
    (async () => {
      try {
        const data = await ragIngestChunks(source, limit);
        if (mountedRef.current) {
          setChunks(Array.isArray(data.chunks) ? data.chunks : []);
        }
      } catch (err) {
        console.error('[rag-preview] chunks failed:', err);
        if (mountedRef.current) setError(err.message || 'load failed');
      }
    })();
    return () => { mountedRef.current = false; };
  }, [source, limit]);

  if (error) {
    return <div style={{ color: '#f85149', padding: '0.5rem' }}>{error}</div>;
  }
  if (chunks === null) {
    return <div style={{ opacity: 0.7, padding: '0.5rem' }}>Loading chunks…</div>;
  }
  if (chunks.length === 0) {
    return <div style={{ opacity: 0.7, padding: '0.5rem' }}>No chunk text.</div>;
  }

  return (
    <div style={{ padding: '0.25rem 0 0.5rem' }}>
      {chunks.map(c => (
        <div
          key={c.chunk_idx}
          style={{ marginBottom: '0.5rem', borderLeft: '2px solid #30363d', paddingLeft: '0.5rem' }}
        >
          <div style={{ fontSize: '0.7rem', opacity: 0.6 }}>chunk #{c.chunk_idx}</div>
          <pre
            style={{
              whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0,
              fontSize: '0.78rem', maxHeight: '12rem', overflowY: 'auto',
            }}
          >
            {c.content}
          </pre>
        </div>
      ))}
    </div>
  );
}
