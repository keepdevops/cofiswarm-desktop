import React from 'react';

function recallNotice(rag) {
  if (!rag) return '';
  // in_prompt: the hits left after the coordinator's cap on recalled text.
  let n = 0;
  if (Number.isInteger(rag.in_prompt)) n = rag.in_prompt;
  else if (Array.isArray(rag.hits)) n = rag.hits.length;
  if (rag.used && n > 0) return `Recalled ${n} past answer${n === 1 ? '' : 's'}`;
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
