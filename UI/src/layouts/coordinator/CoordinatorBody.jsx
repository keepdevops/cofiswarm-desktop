import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import SwarmEditor from '../../components/SwarmEditor';
import { parseFenceInfo } from '../../utils/codeExtractorFence.parse';
import { normalizeLanguage } from '../../utils/codeExtractorDetect';
import { AGENT_HEADING, editReply, parseReply, shownCode } from './replySegments';

// .md / .markdown files open in this editor.
const MARKDOWN_FILE = /\.(md|markdown)$/i;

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

function FenceEditor({ segment, onChange }) {
  return (
    <SwarmEditor
      code={shownCode(segment)}
      language={editorLanguage(segment.info)}
      editable={false}
      onChange={onChange}
      height="100%"
      width="100%"
    />
  );
}

// `onEdit(segmentIndex, value)`
function SectionBody({ section, onEdit }) {
  const { text, segments } = section;
  if (!segments) return text ? <Prose text={text} /> : null;
  const writer = (i) => (onEdit ? (val) => onEdit(i, val) : undefined);

  // Commentary gets its own editor so Edit notes changes the markdown and leaves
  // the fenced code in place. Both sit in one pane.
  if (section.hasComment) {
    return (
      <div className="cf-reply-doc">
        {segments.map((segment, i) => {
          if (segment.kind === 'code') {
            return <FenceEditor key={`c${i}`} segment={segment} onChange={writer(i)} />;
          }
          // A note cleared here keeps its editor; one that was empty never had one.
          if (!segment.code) return null;
          return (
            <SwarmEditor
              key={`n${i}`}
              code={shownCode(segment)}
              language="markdown"
              editable={false}
              onChange={writer(i)}
              height="100%"
              width="100%"
            />
          );
        })}
      </div>
    );
  }

  return (
    <>
      {segments.map((segment, i) => (
        segment.kind === 'code'
          ? <FenceEditor key={i} segment={segment} onChange={writer(i)} />
          : null
      ))}
    </>
  );
}

/**
 * A coordinator reply. Fenced code opens in SwarmEditor. Markdown written around
 * those fences opens beside it, with Edit notes, in the same pane. A reply with
 * no fence stays plain text, with **agent** lines called out. Edits go through onEdit.
 */
function CoordinatorBody({ text, messageId, onEdit }) {
  const raw = String(text ?? '');
  // While `text` is what was last edited here, its parts stay as they were opened: typing
  // a fence or a heading must not take the editor away under the cursor.
  const [edited, setEdited] = useState(null);
  const doc = useMemo(() => (edited?.raw === raw ? edited : parseReply(raw)), [edited, raw]);
  // The newest parts: two changes can come before a render.
  const docRef = useRef(doc);
  useLayoutEffect(() => { docRef.current = doc; }, [doc]);

  const edit = useCallback((sectionIndex, segmentIndex, value) => {
    const next = editReply(docRef.current, sectionIndex, segmentIndex, value);
    if (next === docRef.current) return;
    docRef.current = next;
    setEdited(next);
    onEdit(messageId, next.raw);
  }, [onEdit, messageId]);

  return (
    <>
      {doc.sections.map((section, index) => (
        <React.Fragment key={index}>
          {section.name ? <span className="cf-msg__agent">{section.name}</span> : null}
          <SectionBody
            section={section}
            onEdit={onEdit ? (segmentIndex, value) => edit(index, segmentIndex, value) : undefined}
          />
        </React.Fragment>
      ))}
    </>
  );
}

// Memoized: during a live run the parent re-renders on every streamed token.
// Committed messages have stable `text`, so memo keeps their CodeMirror subtrees
// from re-rendering each token.
export default React.memo(CoordinatorBody);
