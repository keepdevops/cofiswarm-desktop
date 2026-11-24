import React from 'react';

function recallNotice(rag) {
  if (!rag) return '';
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

/** Save and recall choices for the next prompt, and what the last run recalled. */
export default function MemoryControl({ prefs, setPref, unsaved = false, rag = null }) {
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
      {unsaved && <span className="cf-memory__unsaved" role="alert">This choice will not be remembered</span>}
      <span className="cf-memory__notice" role="status">{recallNotice(rag)}</span>
    </div>
  );
}
