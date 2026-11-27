import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listLessons, deleteLesson } from '../../api/client';
import './LessonsPanel.css';

// downs - ups >= 2 (D6): the store no longer recalls the lesson.
const isRetired = (lesson) => lesson.downs - lesson.ups >= 2;

function dateOf(iso) {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleDateString();
}

function Row({ lesson, state, onDelete }) {
  const deleting = state?.status === 'deleting';
  return (
    <li className="cf-lessons__row">
      <p className="cf-lessons__prompt" title={lesson.prompt}>{lesson.prompt}</p>
      <p className="cf-lessons__lesson">{lesson.lesson}</p>
      <div className="cf-lessons__meta">
        <span>{dateOf(lesson.created_at)}</span>
        <span title="Runs that used it and were upvoted, and downvoted">{`+${lesson.ups} / -${lesson.downs}`}</span>
        {isRetired(lesson) && <span className="cf-lessons__retired">No longer recalled</span>}
        <button type="button" className="cf-lessons__delete" disabled={deleting}
          aria-label={`${deleting ? 'Deleting' : 'Delete'} the lesson for: ${lesson.prompt}`} onClick={() => onDelete(lesson.run_id)}>
          {deleting ? 'Deleting…' : 'Delete'}
        </button>
      </div>
      {state?.status === 'failed' && <p className="cf-lessons__error" role="alert">{state.error}</p>}
    </li>
  );
}

/** The saved lessons, newest first (first page only), each with a Delete. Loads when it mounts. */
export default function LessonsPanel({ onClose }) {
  const [load, setLoad] = useState({ status: 'loading' });
  const [rows, setRows] = useState({});  // run_id -> { status: 'deleting' | 'failed', error }
  const alive = useRef(false);
  const refetched = useRef(false);  // one refetch per empty page: a store that keeps saying so must not loop
  // Set on every mount: StrictMode mounts, unmounts and remounts in dev.
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const reload = useCallback(async () => {
    setLoad({ status: 'loading' });
    try {
      const page = await listLessons();
      if (page.lessons.length > 0) refetched.current = false;
      if (alive.current) setLoad({ status: 'ready', lessons: page.lessons, total: page.total });
    } catch (err) {
      console.error('[LessonsPanel] the lessons were not loaded:', err);
      if (alive.current) setLoad({ status: 'error', error: err.message });
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  const retry = () => { refetched.current = false; reload(); };

  const remove = useCallback(async (runId) => {
    const mark = (state) => alive.current && setRows((r) => ({ ...r, [runId]: state }));
    refetched.current = false;  // a user action: an emptied page may fetch the next ones
    mark({ status: 'deleting' });
    try {
      await deleteLesson(runId);
    } catch (err) {
      console.error('[LessonsPanel] the lesson was not deleted:', err);
      mark({ status: 'failed', error: err.message });
      return;
    }
    if (!alive.current) return;
    setRows(({ [runId]: _gone, ...rest }) => rest);
    // Functional: deletes can overlap, each must start from the latest list.
    setLoad((now) => (now.status !== 'ready' ? now : {
      status: 'ready', lessons: now.lessons.filter((l) => l.run_id !== runId), total: Math.max(0, now.total - 1),
    }));
  }, []);

  const ready = load.status === 'ready';
  // The page is empty but more remain: fetch the next ones.
  const needMore = ready && load.lessons.length === 0 && load.total > 0;
  useEffect(() => {
    if (!needMore || refetched.current) return;
    refetched.current = true;
    reload();
  }, [needMore, reload]);
  return (
    <section className="cf-lessons" aria-label="Lessons">
      <header className="cf-lessons__head">
        <strong>Lessons</strong>
        {ready && load.total > load.lessons.length && (
          <span className="cf-lessons__count">{`Showing ${load.lessons.length} of ${load.total}`}</span>
        )}
        <button type="button" onClick={onClose}>Close</button>
      </header>
      {load.status === 'loading' && <p role="status">Loading lessons…</p>}
      {load.status === 'error' && (
        <p className="cf-lessons__error" role="alert">
          {load.error} <button type="button" onClick={retry}>Retry</button>
        </p>
      )}
      {ready && load.lessons.length === 0 && <p className="cf-lessons__empty">No lessons yet</p>}
      {ready && load.lessons.length > 0 && (
        <ul className="cf-lessons__list">
          {load.lessons.map((l) => <Row key={l.run_id} lesson={l} state={rows[l.run_id]} onDelete={remove} />)}
        </ul>
      )}
    </section>
  );
}
