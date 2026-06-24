import { useCallback, useEffect, useRef, useState } from 'react';
import { ragIngestList } from '../api/swarmApi';

// Pull indexed documents one page at a time. The store can hold thousands of
// sources (see orchestration/rag/store.py list_sources limit/offset), so we
// never fetch or render them all at once.
export const PAGE_SIZE = 200;

// How long to wait after the last keystroke before hitting the server.
const FILTER_DEBOUNCE_MS = 250;

/**
 * Paged loader for the RAG document list. `source` is a substring filter
 * applied server-side (debounced) across the whole store, so paging and the
 * total reflect the filtered set. Returns the docs loaded so far plus
 * loadMore() to append the next page and reload() to start over. All failures
 * are logged loudly and surfaced via `error` (CLAUDE.md §2).
 */
export default function useRagDocuments(source = '', refreshToken = 0) {
  const [docs, setDocs] = useState([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [debouncedSource, setDebouncedSource] = useState(source);
  // Set true on (re)mount, not just at useRef init: React 18 StrictMode mounts,
  // runs cleanup (flipping this false), then remounts. Without re-arming here the
  // ref stays false, so every async guard below drops its result and the list
  // hangs on "Loading…" forever (dev only — StrictMode double-invoke).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSource(source), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [source]);

  const fetchPage = useCallback(async (offset) => {
    const data = await ragIngestList({
      limit: PAGE_SIZE, offset, source: debouncedSource.trim() || undefined,
    });
    return {
      documents: Array.isArray(data?.documents) ? data.documents : [],
      total: Number.isFinite(data?.total) ? data.total : 0,
    };
  }, [debouncedSource]);

  const reload = useCallback(async () => {
    if (mountedRef.current) { setLoading(true); setError(null); }
    try {
      const { documents, total: t } = await fetchPage(0);
      if (!mountedRef.current) return;
      setDocs(documents);
      setTotal(t);
    } catch (err) {
      console.error('[rag-docs] list failed:', err);
      if (mountedRef.current) setError(err.message || 'list failed');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [fetchPage]);

  const loadMore = useCallback(async () => {
    if (mountedRef.current) setLoading(true);
    try {
      const { documents, total: t } = await fetchPage(docs.length);
      if (!mountedRef.current) return;
      setDocs(prev => prev.concat(documents));
      setTotal(t);
    } catch (err) {
      console.error('[rag-docs] load more failed:', err);
      if (mountedRef.current) setError(err.message || 'load more failed');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [fetchPage, docs.length]);

  useEffect(() => { reload(); }, [reload, refreshToken]);

  return { docs, total, loading, error, hasMore: docs.length < total, loadMore, reload };
}
