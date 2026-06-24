import React, { useState } from 'react';
import Button from './Button';
import { fmtTime } from './ragAdminFormat';
import useRagDocuments from './useRagDocuments';

/**
 * Browse files already indexed in the RAG database and pick one.
 * Unlike the OS file dialog (which browses the local disk to ingest new
 * files), this lists documents from the RAG store and calls onSelect(doc)
 * so the caller can insert a reference into the prompt.
 *
 * The list is paged and the filter searches the whole store server-side
 * (see useRagDocuments) — "Load more" appends the next page of matches.
 */
export default function RagFilePicker({ onSelect, onClose }) {
  const [query, setQuery] = useState('');
  const { docs, total, loading, error, hasMore, loadMore } = useRagDocuments(query);

  const firstLoad = loading && docs.length === 0;

  return (
    <div className="help-overlay" onClick={onClose}>
      <div className="help-modal" onClick={e => e.stopPropagation()}>
        <div className="help-header">
          <span>Choose from RAG database</span>
          <Button variant="ghost" size="xs" className="help-close" onClick={onClose}>✕</Button>
        </div>
        <div className="help-body">
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter by source path…"
            autoFocus
            style={{ width: '100%', marginBottom: '0.75rem', padding: '0.35rem 0.5rem' }}
          />
          {firstLoad && <div style={{ opacity: 0.7 }}>Loading indexed documents…</div>}
          {error && <div style={{ color: '#f85149' }}>{error}</div>}
          {!firstLoad && !error && docs.length === 0 && (
            <div style={{ opacity: 0.7 }}>
              {query.trim() ? 'No matching documents.' : 'No documents indexed yet.'}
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
                      <Button
                        variant="primary"
                        size="xs"
                        onClick={() => { onSelect?.(d); onClose?.(); }}
                      >
                        INSERT
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {hasMore && (
            <Button
              variant="ghost"
              size="sm"
              onClick={loadMore}
              disabled={loading}
              style={{ marginTop: '0.5rem' }}
            >
              {loading ? 'Loading…' : 'Load more'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
