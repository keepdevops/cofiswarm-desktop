import React, { useEffect, useState } from 'react';
import Button from './Button';
import { ragIngestHealth } from '../api/swarmApi';
import RagManagePanel from './RagManagePanel';

function RagAdmin({ onClose }) {
  const [health, setHealth] = useState({ loading: true });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const h = await ragIngestHealth();
      if (!cancelled) setHealth({ loading: false, ...h });
    })();
    return () => { cancelled = true; };
  }, []);

  const statusColor = health.loading ? '#888' : health.ok ? '#3fb950' : '#f85149';
  const statusText = health.loading ? 'checking ingest…'
    : health.ok ? `ingest ok (embedder: ${health.embedder || 'unknown'})`
      : `ingest unavailable${health.error ? `: ${health.error}` : ''}`;

  return (
    <div className="help-overlay" onClick={onClose}>
      <div className="help-modal" onClick={e => e.stopPropagation()}>
        <div className="help-header">
          <span>
            <span
              aria-label={statusText}
              title={statusText}
              style={{
                display: 'inline-block',
                width: '0.6rem', height: '0.6rem',
                borderRadius: '50%',
                backgroundColor: statusColor,
                marginRight: '0.4rem',
                verticalAlign: 'middle',
              }}
            />
            RAG Documents
          </span>
          <Button variant="ghost" size="xs" className="help-close" onClick={onClose}>✕</Button>
        </div>
        <div className="help-body">
          <div style={{ marginBottom: '0.75rem', opacity: 0.75, fontSize: '0.85rem' }}>
            The RAG database is populated only by agent responses generated during
            sessions. Browse and remove indexed sources below.
          </div>
          <RagManagePanel refreshToken={0} />
        </div>
      </div>
    </div>
  );
}

export default RagAdmin;
