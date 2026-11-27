import { useEffect, useState } from 'react';
import { writeLesson } from '../../api/client';

// Lesson writes, by run id: { kind: 'saving'|'saved'|'none'|'error', message? }. They
// outlive their reply, as votes do (ReplyOutcome.jsx), so a reply shown again while
// its lesson is written still says so.
const notes = new Map();
const listeners = new Map();

function setNote(runId, note) {
  if (note) notes.set(runId, note);
  else notes.delete(runId);
  (listeners.get(runId) ?? []).forEach((listener) => {
    try { listener(note ?? null); } catch (err) {
      console.error(`replyLessons: reporting the lesson of ${runId} failed:`, err);
    }
  });
}

/** Write a lesson from a run the user just upvoted; one at a time per run. */
export function startLesson(runId) {
  if (notes.get(runId)?.kind === 'saving') return;
  setNote(runId, { kind: 'saving' });
  writeLesson(runId).then(
    ({ lesson }) => setNote(runId, { kind: lesson === null ? 'none' : 'saved' }),
    (err) => {
      console.error(`replyLessons: the lesson of ${runId} was not saved:`, err);
      setNote(runId, { kind: 'error', message: err?.message || 'Lesson not saved' });
    },
  );
}

/** Forget a finished note, once the vote it followed has changed. */
export function dropLesson(runId) {
  if (notes.has(runId) && notes.get(runId).kind !== 'saving') setNote(runId, null);
}

/** The run's lesson note, kept current; null when there is none. */
export function useLessonNote(runId) {
  const [note, setLocal] = useState(() => notes.get(runId) ?? null);
  useEffect(() => {
    setLocal(notes.get(runId) ?? null);
    const set = listeners.get(runId) ?? new Set();
    listeners.set(runId, set);
    set.add(setLocal);
    return () => {
      set.delete(setLocal);
      if (!set.size) listeners.delete(runId);
    };
  }, [runId]);
  return note;
}
