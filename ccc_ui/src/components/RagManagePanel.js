import React, { useState } from 'react';
import Button from './Button';
import { ragIngestDelete } from '../api/swarmApi';
import { fmtTime } from './ragAdminFormat';
import useRagDocuments from './useRagDocuments';

export default function RagManagePanel({ refreshToken = 0 }) {
  const [query, setQuery] = useState('');
  const { docs, total, loading, error, hasMore, loadMore, reload } =
    useRagDocuments(query, refreshToken);

  const onDelete = async (source) => {
    if (!window.confirm(`Remove all chunks for ${source}?`)) return;
    try {
      await ragIngestDelete(source);
      await reload();
    } catch (err) {
      console.error('[rag-manage] delete failed:', err);
      window.alert(`Delete failed: ${err.message}`);
    }
  };

  return (
    <div className="help-section">
      <h3>Indexed documents</h3>
      {error && (
        <div style={{ color: '#f85149', marginBottom: '0.5rem' }}>{error}</div>
      )}
      {(docs.length > 0 || query.trim()) && (
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Filter by source path…"
          style={{ width: '100%', marginBottom: '0.5rem', padding: '0.35rem 0.5rem' }}
        />
      )}
      {docs.length === 0 && !error && !loading && (
        <div style={{ opacity: 0.7 }}>
          {query.trim() ? 'No matching documents.' : 'No documents yet.'}
        </div>
      )}
      {total > 0 && (
        <div style={{ opacity: 0.7, marginBottom: '0.5rem', fontSize: '0.8rem' }}>
          {docs.length} of {total} {query.trim() ? 'matches' : 'documents'} loaded
        </div>
      )}
      {docs.length > 0 && (
        <table style={{ width: '100%', fontSize: '0.85rem' }}>
          <thead>
            <tr style={{ textAlign: 'left', opacity: 0.7 }}>
              <th>source</th><th>chunks</th><th>indexed</th><th />
            </tr>
          </thead>
          <tbody>
            {docs.map(d => (
              <tr key={d.source_path}>
                <td title={d.source_path} style={{ wordBreak: 'break-all' }}>{d.source_path}</td>
                <td>{d.chunks}</td>
                <td>{fmtTime(d.latest)}</td>
                <td>
                  <Button variant="outline-error" size="xs" onClick={() => onDelete(d.source_path)}>
                    DELETE
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem' }}>
        {hasMore && (
          <Button variant="ghost" size="sm" onClick={loadMore} disabled={loading}>
            {loading ? 'Loading…' : 'Load more'}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={reload} disabled={loading}>
          REFRESH
        </Button>
      </div>
    </div>
  );
}
