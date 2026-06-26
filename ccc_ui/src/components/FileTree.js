import React, { useCallback, useEffect, useState } from 'react';
import Button from './Button';
import { listDir, readFile } from '../api/filesApi';

/**
 * Directory browser for the active session's file workspace (:8002 sidecar).
 * Unlike the OS file dialog (browser-local, one file) this walks the real
 * server-side workspace tree: folders expand lazily via listDir, and clicking
 * a file calls readFile and hands {path, content, language} to onOpenFile so
 * the CodeMirror editor can load it. All failures are surfaced, never silent
 * (CLAUDE.md §3).
 */

function joinPath(dir, name) {
  return dir ? `${dir}/${name}` : name;
}

// One directory level — self-fetches its children when expanded. Recurses for
// nested folders. `depth` only drives indentation.
function DirNode({ sessionId, dirPath, name, depth, onOpenFile }) {
  const [open, setOpen] = useState(depth === 0);
  const [entries, setEntries] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listDir({ sessionId, path: dirPath });
      setEntries(Array.isArray(data?.entries) ? data.entries : []);
    } catch (err) {
      console.error('[file-tree] list failed:', err);
      setError(err.message || 'list failed');
    } finally {
      setLoading(false);
    }
  }, [sessionId, dirPath]);

  // Fetch when first opened (or reopened after a collapse cleared nothing —
  // entries persist, so a re-open is instant unless still null).
  useEffect(() => {
    if (open && entries === null && !loading && !error) load();
  }, [open, entries, loading, error, load]);

  const pad = { paddingLeft: `${depth * 12}px` };

  return (
    <div>
      <div
        className="file-tree-row"
        style={{ ...pad, cursor: 'pointer', userSelect: 'none' }}
        onClick={() => setOpen(o => !o)}
      >
        {open ? '▾' : '▸'} 📁 {name || 'workspace'}
      </div>
      {open && (
        <div>
          {loading && <div style={{ ...pad, opacity: 0.7 }}>Loading…</div>}
          {error && <div style={{ ...pad, color: '#f85149' }}>{error}</div>}
          {entries && entries.length === 0 && !loading && (
            <div style={{ paddingLeft: `${(depth + 1) * 12}px`, opacity: 0.7 }}>empty</div>
          )}
          {entries && entries.map(e => (
            e.is_dir ? (
              <DirNode
                key={e.name}
                sessionId={sessionId}
                dirPath={joinPath(dirPath, e.name)}
                name={e.name}
                depth={depth + 1}
                onOpenFile={onOpenFile}
              />
            ) : (
              <FileRow
                key={e.name}
                sessionId={sessionId}
                filePath={joinPath(dirPath, e.name)}
                name={e.name}
                depth={depth + 1}
                onOpenFile={onOpenFile}
              />
            )
          ))}
        </div>
      )}
    </div>
  );
}

function FileRow({ sessionId, filePath, name, depth, onOpenFile }) {
  const [loading, setLoading] = useState(false);

  const open = async () => {
    setLoading(true);
    try {
      const data = await readFile({ sessionId, path: filePath });
      onOpenFile?.(data);
    } catch (err) {
      console.error('[file-tree] read failed:', err);
      // eslint-disable-next-line no-alert
      window.alert(`Could not open ${name}: ${err.message || 'read failed'}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="file-tree-row"
      style={{ paddingLeft: `${depth * 12}px`, cursor: 'pointer', opacity: loading ? 0.5 : 1 }}
      onClick={open}
      title={filePath}
    >
      📄 {name}
    </div>
  );
}

export default function FileTree({ sessionId, onOpenFile }) {
  const [token, setToken] = useState(0);

  if (!sessionId) {
    return (
      <div className="file-tree" style={{ opacity: 0.7, padding: '0.5rem' }}>
        No active session — start a run to create a workspace.
      </div>
    );
  }

  return (
    <div className="file-tree" style={{ fontSize: '0.85rem' }}>
      <div className="file-tree-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
        <span style={{ opacity: 0.7 }}>WORKSPACE</span>
        <Button variant="ghost" size="xs" onClick={() => setToken(t => t + 1)}>⟳ REFRESH</Button>
      </div>
      {/* Remount the whole tree on refresh so every level re-fetches. */}
      <DirNode
        key={token}
        sessionId={sessionId}
        dirPath=""
        name="workspace"
        depth={0}
        onOpenFile={onOpenFile}
      />
    </div>
  );
}
