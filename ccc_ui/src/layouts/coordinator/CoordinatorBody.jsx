import React, { useMemo, useCallback } from 'react';
import SwarmEditor from '../../components/SwarmEditor';
import { parseFenceInfo } from '../../utils/codeExtractorFence.parse';
import { normalizeLanguage } from '../../utils/codeExtractorDetect';

// Session-workspace files use the same extension map as the files sidecar
// (orchestration/files/session.py). .md / .markdown open in this editor.
const MARKDOWN_FILE = /\.(md|markdown)$/i;

// A whole line of **name**: how a multi-agent reply labels each agent's part.
const AGENT_HEADING = /^\*\*([^*\n]+)\*\*[ \t]*$/gm;

function Prose({ text }) {
  // split() with a capture group puts each heading's name at the odd indexes.
  const pieces = text.split(AGENT_HEADING);
  return (
    <span className="cf-msg__prose">
      {pieces.map((piece, i) => (i % 2 === 1
        ? <span key={i} className="cf-msg__agent">{piece}</span>
        : (i > 0 ? piece.replace(/^\n/, '') : piece)))}
    </span>
  );
}

function editorLanguage(infoLine) {
  const { lang, filename } = parseFenceInfo(infoLine);
  if (MARKDOWN_FILE.test(filename || '')) return 'markdown';
  const normalized = normalizeLanguage(lang || 'text');
  return normalized === 'markdown' ? 'markdown' : normalized;
}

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
          return seg ? <Prose key={i} text={seg} /> : null;
        }
        // Odd index → fenced file. First line is an optional language hint
        // (```python, ```markdown, ```md filename=README.md). Markdown files
        // use the same CodeMirror surface as code, with the markdown mode.
        const nl = seg.indexOf('\n');
        const info = (nl >= 0 ? seg.slice(0, nl) : '').trim();
        const lang = editorLanguage(info);
        const code = (nl >= 0 ? seg.slice(nl + 1) : seg).replace(/\s+$/, '');
        return (
          <SwarmEditor
            key={i}
            code={code}
            language={lang}
            editable={false}
            onChange={onEdit ? (val) => handleBlockEdit(i, val) : undefined}
            height="100%"
            width="100%"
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
