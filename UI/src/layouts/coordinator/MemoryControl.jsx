import React, { useState } from 'react';
import LessonsPanel from './LessonsPanel';

function recallNotice(rag) {
  if (!rag || rag.requested === false) return '';  // lessons only: recall was not asked for
  const hits = Array.isArray(rag.hits) ? rag.hits : [];
  // in_prompt: the hits left after the coordinator's cap on recalled text.
  const used = Number.isInteger(rag.in_prompt) ? rag.in_prompt : hits.length;
  if (rag.used && used > 0) {
    // A long answer is stored in chunks: several hits can be the same answer.
    const answers = new Set(hits.slice(0, used).map((h) => h?.source_path)
      .filter((path) => typeof path === 'string' && path));
    const n = answers.size || used;
    return `Recalled ${n} past answer${n === 1 ? '' : 's'}`;
  }
  return typeof rag.reason === 'string' && rag.reason ? rag.reason : 'No past answers matched';
}

// rag.lessons is present only when the run asked for lessons: the run ids it was given.
function lessonsNotice(rag) {
  if (!rag || !Array.isArray(rag.lessons)) return '';
  const n = rag.lessons.filter((id) => typeof id === 'string' && id).length;
  if (n > 0) return `Used ${n} lesson${n === 1 ? '' : 's'}`;
  return typeof rag.lessons_reason === 'string' && rag.lessons_reason ? rag.lessons_reason : 'No lessons matched';
}

/** Save, recall and lessons choices for the next prompt, and what the last run used. */
export default function MemoryControl({ prefs, setPref, unsaved = false, rag = null }) {
  const [showLessons, setShowLessons] = useState(false);
  const notice = [recallNotice(rag), lessonsNotice(rag)].filter(Boolean).join(' · ');
  return (
    <div className="cf-memory">
      <label className="cf-memory__option" title="Save each answer so later prompts can recall it">
        <input type="checkbox" checked={prefs.save} onChange={(e) => setPref('save', e.target.checked)} />
        Save answers
      </label>
      <label className="cf-memory__option" title="Add matching past answers to the prompt">
        <input type="checkbox" checked={prefs.recall} onChange={(e) => setPref('recall', e.target.checked)} />
        Recall past answers
      </label>
      <label className="cf-memory__option" title="Add matching lessons from earlier accepted runs to the prompt">
        <input type="checkbox" checked={prefs.lessons} onChange={(e) => setPref('lessons', e.target.checked)} />
        Use lessons
      </label>
      <button type="button" className="cf-memory__lessons" aria-expanded={showLessons}
        onClick={() => setShowLessons((open) => !open)}>Lessons…</button>
      {unsaved && <span className="cf-memory__unsaved" role="alert">This choice will not be remembered</span>}
      <span className="cf-memory__notice" role="status">{notice}</span>
      {showLessons && <LessonsPanel onClose={() => setShowLessons(false)} />}
    </div>
  );
}
