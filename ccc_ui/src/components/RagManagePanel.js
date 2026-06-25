import React, { useState } from 'react';
import Button from './Button';
import { ragIngestDelete, ragIngestBatchDelete } from '../api/swarmApi';
import { fmtTime } from './ragAdminFormat';
import useRagDocuments from './useRagDocuments';

export default function RagManagePanel({ refreshToken = 0 }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const { docs, total, loading, error, hasMore, loadMore, reload } =
    useRagDocuments(query, refreshToken);

  const toggle = (source) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  };

  const allVisibleSelected = docs.length > 0 && docs.every(d => selected.has(d.source_path));
  const toggleAll = () => {
    setSelected(prev => {
      if (docs.every(d => prev.has(d.source_path))) {
        const next = new Set(prev);
        docs.forEach(d => next.delete(d.source_path));
        return next;
      }
      const next = new Set(prev);
      docs.forEach(d => next.add(d.source_path));
      return next;
    });
  };

  const onDelete = async (source) => {
    if (!window.confirm(`Remove all chunks for ${source}?`)) return;
    try {
      await ragIngestDelete(source);
      setSelected(prev => {
        const next = new Set(prev);
        next.delete(source);
        return next;
      });
      await reload();
    } catch (err) {
      console.error('[rag-manage] delete failed:', err);
      window.alert(`Delete failed: ${err.message}`);
    }
  };

  const onDeleteSelected = async () => {
    const sources = docs.filter(d => selected.has(d.source_path)).map(d => d.source_path);
    if (sources.length === 0) return;
    if (!window.confirm(`Remove all chunks for ${sources.length} selected document(s)?`)) return;
    setDeleting(true);
    try {
      await ragIngestBatchDelete(sources);
      setSelected(new Set());
    } catch (err) {
      console.error('[rag-manage] batch delete failed:', err);
      window.alert(`Batch delete failed: ${err.message}`);
    } finally {
      setDeleting(false);
      await reload();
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
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: '0.5rem', opacity: 0.85, marginBottom: '0.5rem', fontSize: '0.8rem',
        }}>
          <span style={{ opacity: 0.85 }}>
            {docs.length} of {total} {query.trim() ? 'matches' : 'documents'} loaded
            {selected.size > 0 ? ` · ${selected.size} selected` : ''}
          </span>
          {selected.size > 0 && (
            <Button variant="outline-error" size="xs" onClick={onDeleteSelected} disabled={deleting}>
              {deleting ? 'Deleting…' : `DELETE ${selected.size} SELECTED`}
            </Button>
          )}
        </div>
      )}
      {docs.length > 0 && (
        <table style={{ width: '100%', fontSize: '0.85rem' }}>
          <thead>
            <tr style={{ textAlign: 'left', opacity: 0.7 }}>
              <th style={{ width: '1.5rem' }}>
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleAll}
                  title="Select all loaded"
                />
              </th>
              <th>source</th><th>chunks</th><th>indexed</th><th />
            </tr>
          </thead>
          <tbody>
            {docs.map(d => (
              <tr key={d.source_path}>
                <td>
                  <input
                    type="checkbox"
                    checked={selected.has(d.source_path)}
                    onChange={() => toggle(d.source_path)}
                  />
                </td>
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
