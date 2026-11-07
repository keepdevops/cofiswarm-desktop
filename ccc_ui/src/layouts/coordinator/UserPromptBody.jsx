import React, { useState } from 'react';

export const COLLAPSE_AT = 1500;

/**
 * A prompt the user sent, as shown in the transcript. A pasted document would
 * otherwise fill tens of thousands of pixels and bury the reply beneath it, so a
 * very long one is collapsed until asked for.
 */
export default function UserPromptBody({ text }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > COLLAPSE_AT;
  return (
    <>
      <span className="cf-msg__prompt">
        {long && !expanded ? `${text.slice(0, COLLAPSE_AT)}…` : text}
      </span>
      {long && (
        <button type="button" className="cf-msg__more" aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}>
          {expanded ? 'Show less' : `Show all (${text.length.toLocaleString('en-US')} characters)`}
        </button>
      )}
    </>
  );
}
