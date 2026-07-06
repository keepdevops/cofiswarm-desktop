import React, { useMemo } from 'react';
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

/**
 * langMap moved to module scope to avoid re-creation on every render.
 * Maps normalized language keys to their CodeMirror extension functions.
 */
const langMap = {
  cpp, 'c++': cpp,
  python, py: python,
  javascript, js: javascript,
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
  { tag: t.invalid, color: 'var(--color-error)' }
]);

const themeExtensions = [editorTheme, syntaxHighlighting(highlightStyle)];

const SwarmEditor = ({ 
  code = '', 
  language = 'text', 
  editable = false, 
  onChange, 
  height = '400px' 
}) => {

  // Memoize extensions so the editor doesn't flicker/reset unless language changes
  const extensions = useMemo(() => {
    const langFunc = langMap[language.toLowerCase()];
    // Always include the token-driven theme; append the language pack when known.
    return langFunc ? [...themeExtensions, langFunc()] : [...themeExtensions];
  }, [language]);

  return (
    <div className="matrix-editor-wrapper" style={{ border: '1px solid var(--color-border)', borderRadius: '4px' }}>
      <CodeMirror
        value={code}
        height={height}
        extensions={extensions}
        readOnly={!editable}
        // Only attach onChange if we are in editable mode
        onChange={editable ? onChange : undefined}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          highlightActiveLine: editable, // Only highlight line when user is editing
          syntaxHighlighting: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: editable
        }}
        style={{ fontSize: '14px', textAlign: 'left' }}
      />
    </div>
  );
};

export default SwarmEditor;
