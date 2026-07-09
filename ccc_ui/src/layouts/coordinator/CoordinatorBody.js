import React, { useMemo, useCallback } from 'react';
import SwarmEditor from '../../components/SwarmEditor';

/**
 * Renders a coordinator-team reply, splitting it on ``` fences so that fenced
 * code blocks land in a read-only CodeMirror 6 editor (SwarmEditor) while the
 * surrounding prose stays plain text. Odd-indexed segments of a ```-split are
 * code; even-indexed are prose. The first line of a code segment is treated as
 * the language hint (```python, ```cpp, …) and stripped from the body.
 *
 * A malformed reply with an unterminated fence would otherwise render its tail
 * as code; we guard by falling back to prose when a closing fence is missing.
 *
 * When `onEdit(messageId, newText)` is supplied, in-editor code edits are
 * reconstructed back into the full ```-fenced message and lifted up so the
 * caller can persist them into the transcript. Omit it (live streaming block)
 * to keep the editors read-only-with-no-persistence.
 */
function CoordinatorBody({ text, messageId, onEdit }) {
  const parts = useMemo(() => {
    const raw = String(text ?? '');
    const segments = raw.split('```');
    // A well-formed reply has an odd number of segments (prose/code/prose…).
    // An even count means an unterminated fence — treat the dangling tail as
    // prose by merging it back so we never show half-open code.
    if (segments.length % 2 === 0) {
      const tail = segments.pop();
      segments[segments.length - 1] += '```' + tail;
    }
    return segments;
  }, [text]);

  // Reconstruct the whole message when one code block is edited: swap the edited
  // segment's body while preserving its language-hint line, then re-fence by
  // rejoining every raw segment on ```. Lifted via onEdit so Workspace persists it.
  const handleBlockEdit = useCallback((idx, newCode) => {
    if (!onEdit) return;
    const seg = parts[idx];
    const nl = seg.indexOf('\n');
    const langLine = nl >= 0 ? seg.slice(0, nl) : '';
    const next = parts.slice();
    next[idx] = (langLine ? langLine + '\n' : '') + newCode + '\n';
    onEdit(messageId, next.join('```'));
  }, [parts, onEdit, messageId]);

  return (
    <>
      {parts.map((seg, i) => {
        // Even index → prose. Preserve whitespace/newlines with a wrapper.
        if (i % 2 === 0) {
          return seg ? (
            <span key={i} className="cf-msg__prose">{seg}</span>
          ) : null;
        }
        // Odd index → fenced code. First line is an optional language hint.
        const nl = seg.indexOf('\n');
        const lang = (nl >= 0 ? seg.slice(0, nl) : '').trim() || 'text';
        const code = (nl >= 0 ? seg.slice(nl + 1) : seg).replace(/\s+$/, '');
        return (
          <SwarmEditor
            key={i}
            code={code}
            language={lang}
            editable={false}
            onChange={onEdit ? (val) => handleBlockEdit(i, val) : undefined}
            height="auto"
          />
        );
      })}
    </>
  );
}

// Memoized: during a live run the parent re-renders on every streamed token.
// Committed messages have stable `text`, so memo keeps their (heavy, CodeMirror-
// backed) subtrees from re-rendering each token — the main source of scroll jank.
export default React.memo(CoordinatorBody);
