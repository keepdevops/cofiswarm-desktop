import React, { useMemo, useCallback } from 'react';
import SwarmEditor from '../../components/SwarmEditor';
import { parseFenceInfo } from '../../utils/codeExtractorFence.parse';
import { normalizeLanguage } from '../../utils/codeExtractorDetect';

// .md / .markdown files open in this editor.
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

// A well-formed reply has an odd number of ``` segments. An even count is an
// unterminated fence: keep the tail as prose so a half-open block is not an editor.
function fenceParts(raw) {
  const segments = raw.split('```');
  const closed = segments.length % 2 === 1 && segments.length > 1;
  if (segments.length % 2 === 0) {
    const tail = segments.pop();
    segments[segments.length - 1] += '```' + tail;
  }
  const hasComment = closed && segments.some((seg, i) => i % 2 === 0 && seg.trim());
  return { segments, closed, hasComment };
}

function agentSections(raw) {
  const pieces = raw.split(AGENT_HEADING);
  if (pieces.length === 1) return [{ name: null, body: raw }];
  const out = [];
  if (pieces[0]) out.push({ name: null, body: pieces[0] });
  for (let i = 1; i < pieces.length; i += 2) {
    const body = pieces[i + 1] ?? '';
    out.push({ name: pieces[i], body: out.length ? body.replace(/^\n/, '') : body });
  }
  return out;
}

function joinSections(sections) {
  return sections.map((s) => (s.name ? `**${s.name}**\n${s.body}` : s.body)).join('\n\n');
}

function writeSegment(segments, idx, value, prose) {
  const next = segments.slice();
  if (prose) {
    const trimmed = value.replace(/^\n+|\n+$/g, '');
    next[idx] = trimmed ? `${trimmed}\n` : '\n';
  } else {
    const seg = segments[idx];
    const nl = seg.indexOf('\n');
    const langLine = nl >= 0 ? seg.slice(0, nl) : '';
    next[idx] = (langLine ? langLine + '\n' : '') + value.replace(/\s+$/, '') + '\n';
  }
  return next.join('```');
}

function FenceEditor({ seg, onChange }) {
  const nl = seg.indexOf('\n');
  const info = (nl >= 0 ? seg.slice(0, nl) : '').trim();
  const code = (nl >= 0 ? seg.slice(nl + 1) : seg).replace(/\s+$/, '');
  return (
    <SwarmEditor
      code={code}
      language={editorLanguage(info)}
      editable={false}
      onChange={onChange}
      height="100%"
      width="100%"
    />
  );
}

function SectionBody({ text, onEdit }) {
  const parts = useMemo(() => fenceParts(text), [text]);

  const write = useCallback((idx, value, prose) => {
    if (!onEdit) return;
    onEdit(writeSegment(parts.segments, idx, value, prose));
  }, [parts, onEdit]);

  if (!text) return null;
  if (!parts.closed) return <Prose text={text} />;

  // Commentary gets its own editor so Edit notes changes the markdown and leaves
  // the fenced code in place. Both sit in one pane.
  if (parts.hasComment) {
    return (
      <div className="cf-reply-doc">
        {parts.segments.map((seg, i) => {
          if (i % 2 === 0) {
            const note = seg.replace(/^\n+|\n+$/g, '');
            if (!note) return null;
            return (
              <SwarmEditor
                key={`n${i}`}
                code={note}
                language="markdown"
                editable={false}
                onChange={onEdit ? (val) => write(i, val, true) : undefined}
                height="100%"
                width="100%"
              />
            );
          }
          return (
            <FenceEditor
              key={`c${i}`}
              seg={seg}
              onChange={onEdit ? (val) => write(i, val, false) : undefined}
            />
          );
        })}
      </div>
    );
  }

  return (
    <>
      {parts.segments.map((seg, i) => (
        i % 2 === 0 ? null : (
          <FenceEditor
            key={i}
            seg={seg}
            onChange={onEdit ? (val) => write(i, val, false) : undefined}
          />
        )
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
  const sections = useMemo(() => agentSections(raw), [raw]);
  const editSection = useCallback((index, body) => {
    if (!onEdit) return;
    const next = sections.slice();
    next[index] = { ...next[index], body };
    onEdit(messageId, joinSections(next));
  }, [sections, onEdit, messageId]);

  return (
    <>
      {sections.map((section, index) => (
        <React.Fragment key={index}>
          {section.name ? <span className="cf-msg__agent">{section.name}</span> : null}
          <SectionBody
            text={section.body}
            onEdit={onEdit ? (body) => editSection(index, body) : undefined}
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
