import React, { useMemo, useState, useEffect, useCallback } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

// Language Pack Imports
import { cpp } from '@codemirror/lang-cpp';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { rust } from '@codemirror/lang-rust';
import { go } from '@codemirror/lang-go';
import { java } from '@codemirror/lang-java';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { sql } from '@codemirror/lang-sql';
import { php } from '@codemirror/lang-php';
import { markdown } from '@codemirror/lang-markdown';
import { xml } from '@codemirror/lang-xml';
import { parseFenceInfo } from '../utils/codeExtractorFence.parse';
import { normalizeLanguage } from '../utils/codeExtractorDetect';

/**
 * langMap moved to module scope to avoid re-creation on every render.
 * Maps normalized language keys to their CodeMirror extension functions.
 */
const langMap = {
  cpp, 'c++': cpp,
  python, py: python,
  javascript, js: javascript,
  jsx: () => javascript({ jsx: true }),
  typescript: () => javascript({ typescript: true }), ts: () => javascript({ typescript: true }),
  tsx: () => javascript({ jsx: true, typescript: true }),
  rust, rs: rust,
  go,
  java,
  json,
  html,
  css,
  sql,
  php,
  markdown, md: markdown,
  xml
};

/**
 * Editor chrome, driven entirely by the app's CSS design tokens via var().
 * Because EditorView.theme injects these rules onto elements that live inside
 * document.body, the var() references resolve against whatever [data-theme] is
 * active — so the editor tracks all 11 themes (light + dark + CVD) with no JS
 * theme detection. Scrollbars are styled explicitly so they stay visible on
 * both light and dark surfaces.
 */
const editorTheme = EditorView.theme({
  '&': {
    color: 'var(--color-text-body)',
    backgroundColor: 'var(--color-bg-surface)'
  },
  '.cm-content': { caretColor: 'var(--color-accent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--color-primary-tint)'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--color-bg-elevated)',
    color: 'var(--color-text-muted)',
    border: 'none'
  },
  '.cm-activeLine': { backgroundColor: 'var(--color-primary-tint-xs)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--color-primary-tint-sm)' },
  '.cm-scroller': {
    overflow: 'auto',
    scrollbarWidth: 'thin',
    scrollbarColor: 'var(--color-border) var(--color-bg-elevated)'
  },
  '.cm-scroller::-webkit-scrollbar': { width: '12px', height: '12px' },
  '.cm-scroller::-webkit-scrollbar-track': { background: 'var(--color-bg-elevated)' },
  '.cm-scroller::-webkit-scrollbar-thumb': {
    backgroundColor: 'var(--color-border)',
    borderRadius: '6px',
    border: '2px solid var(--color-bg-elevated)'
  },
  '.cm-scroller::-webkit-scrollbar-thumb:hover': { backgroundColor: 'var(--color-text-muted)' }
});

/**
 * Syntax colors mapped to design-token hues so highlighting re-tints per theme.
 */
const highlightStyle = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--color-text-muted)', fontStyle: 'italic' },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword], color: 'var(--color-purple)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--color-success)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--color-orange)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--color-cyan)' },
  { tag: [t.typeName, t.className, t.tagName], color: 'var(--color-accent)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--color-primary)' },
  { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--color-text-dim)' },
  { tag: [t.variableName, t.name], color: 'var(--color-text-body)' },
  { tag: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4], color: 'var(--color-accent)', fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: [t.link, t.url], color: 'var(--color-cyan)' },
  { tag: t.invalid, color: 'var(--color-error)' }
]);

const themeExtensions = [editorTheme, syntaxHighlighting(highlightStyle)];

// Markdown view keeps the commentary and still highlights each fenced language.
function fencedLanguage(info) {
  const { lang, filename } = parseFenceInfo(info);
  const namedMarkdown = /\.(md|markdown)$/i.test(filename || '');
  const key = namedMarkdown ? 'markdown' : normalizeLanguage(lang || '');
  if (!key || key === 'text' || key === 'markdown') return null;
  const langFunc = langMap[key];
  if (!langFunc) return null;
  const support = langFunc();
  return support && support.language ? support.language : support;
}

const markdownView = markdown({ codeLanguages: fencedLanguage });

/**
 * File extension per language key, so Save/Open name the blob sensibly.
 * Falls back to `.txt` for prose and unknown hints.
 */
const extMap = {
  cpp: 'cpp', 'c++': 'cpp', python: 'py', py: 'py',
  javascript: 'js', js: 'js', jsx: 'jsx', typescript: 'ts', ts: 'ts', tsx: 'tsx',
  rust: 'rs', rs: 'rs', go: 'go',
  java: 'java', json: 'json', html: 'html', css: 'css', sql: 'sql',
  php: 'php', markdown: 'md', md: 'md', xml: 'xml',
  bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', yaml: 'yaml', yml: 'yaml', c: 'c'
};

// How long a toolbar action's result stays on screen.
const STATUS_MS = 2500;

const SwarmEditor = ({
  code = '',
  language = 'text',
  editable = false,
  onChange,
  height = '100%',
  width = '100%'
}) => {

  // Local editing state: the toolbar's Edit button toggles read-only even when
  // the caller mounted us read-only (e.g. rendered coordinator code blocks).
  const [isEditing, setIsEditing] = useState(editable);
  // Working copy so edits survive without a controlled parent. Re-synced when
  // the upstream `code` changes (new streamed message / different block).
  const [draft, setDraft] = useState(code);
  useEffect(() => { setDraft(code); }, [code]);

  // Memoize extensions so the editor doesn't flicker/reset unless language changes
  const extensions = useMemo(() => {
    const key = language.toLowerCase();
    // Commentary around a snippet is markdown; fenced code inside it stays highlighted.
    const pack = (key === 'markdown' || key === 'md')
      ? markdownView
      : (langMap[key] ? langMap[key]() : null);
    return pack ? [...themeExtensions, pack] : [...themeExtensions];
  }, [language]);

  const handleChange = useCallback((val) => {
    setDraft(val);
    if (onChange) onChange(val);
  }, [onChange]);

  // The result of the last toolbar action, shown beside the buttons, so a copy or
  // download that silently did nothing (or was refused) is visible.
  const [status, setStatus] = useState({ text: '', failed: false });
  useEffect(() => {
    if (!status.text) return undefined;
    const t = setTimeout(() => setStatus({ text: '', failed: false }), STATUS_MS);
    return () => clearTimeout(t);
  }, [status]);
  const report = (text, failed = false) => setStatus({ text, failed });

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(draft);
      report('Copied');
    } catch (err) {
      // Fail loudly: clipboard is denied in insecure contexts / some browsers.
      console.error('[SwarmEditor] copy to clipboard failed:', err);
      report('Copy failed: the browser refused the clipboard', true);
    }
  }, [draft]);

  const fileName = useCallback(
    () => `snippet.${extMap[language.toLowerCase()] || 'txt'}`,
    [language]
  );

  const handleSave = useCallback(() => {
    let url;
    try {
      const blob = new Blob([draft], { type: 'text/plain;charset=utf-8' });
      url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName();
      document.body.appendChild(a);
      a.click();
      a.remove();
      report(`Downloading ${a.download}`);
    } catch (err) {
      console.error('[SwarmEditor] save/download failed:', err);
      report('Save failed', true);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }, [draft, fileName]);

  const handleOpen = useCallback(() => {
    try {
      const blob = new Blob([draft], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      // Not 'noopener': that makes open() return null even on success, so a
      // blocked popup could not be told apart. Cut the link by hand instead.
      const win = window.open(url, '_blank');
      if (win) {
        win.opener = null;
      } else {
        console.error('[SwarmEditor] open in new tab was blocked by the browser');
        report('The browser blocked the new tab', true);
      }
      // Revoke after a tick so the new tab has time to load the blob.
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      console.error('[SwarmEditor] open in new tab failed:', err);
      report('Open failed', true);
    }
  }, [draft]);

  const notes = language === 'markdown' || language === 'md';
  const editLabel = notes ? 'Edit notes' : 'Edit';

  return (
    <div className={`matrix-editor-wrapper${notes ? ' matrix-editor-wrapper--doc' : ''}`} style={{ border: '1px solid var(--color-border)', borderRadius: '4px' }}>
      <div className="matrix-editor-toolbar">
        <span className="matrix-editor-toolbar__lang">{language}</span>
        <span role="status" aria-live="polite"
          className={`matrix-editor-toolbar__status${status.failed ? ' matrix-editor-toolbar__status--error' : ''}`}>
          {status.text}
        </span>
        <div className="matrix-editor-toolbar__actions">
          <button
            type="button"
            className={`cf-btn cf-btn--sm cf-btn--ghost${isEditing ? ' cf-btn--on' : ''}`}
            onClick={() => setIsEditing((v) => !v)}
            title={isEditing ? 'Return to read-only' : (notes ? 'Edit the markdown commentary' : 'Edit this snippet')}
          >
            {isEditing ? 'Editing' : editLabel}
          </button>
          <button type="button" className="cf-btn cf-btn--sm cf-btn--ghost" onClick={handleCopy} title="Copy to clipboard">Copy</button>
          <button type="button" className="cf-btn cf-btn--sm cf-btn--ghost" onClick={handleOpen} title="Open in a new tab">Open</button>
          <button type="button" className="cf-btn cf-btn--sm cf-btn--ghost" onClick={handleSave} title="Download as a file">Save</button>
        </div>
      </div>
      <CodeMirror
        value={draft}
        height={height}
        width={width}
        extensions={extensions}
        readOnly={!isEditing}
        onChange={handleChange}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          highlightActiveLine: isEditing, // Only highlight line when user is editing
          syntaxHighlighting: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: isEditing
        }}
        style={{ fontSize: '14px', textAlign: 'left' }}
      />
    </div>
  );
};

export default SwarmEditor;
