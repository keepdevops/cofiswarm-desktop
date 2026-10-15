import React from 'react';
import { render, screen } from '@testing-library/react';
import CoordinatorBody from './CoordinatorBody';

// A coordinator reply mixing prose with a fenced Python block.
const REPLY = [
  'Here is the fix:',
  '```python',
  'def add(a, b):',
  '    return a + b',
  '```',
  'Let me know if you need tests.',
].join('\n');

test('coordinator code-block reply renders prose as text and code in a CodeMirror editor', () => {
  const { container } = render(<CoordinatorBody text={REPLY} />);

  // Prose segments survive as plain text.
  expect(screen.getByText(/Here is the fix:/)).toBeTruthy();
  expect(screen.getByText(/Let me know if you need tests\./)).toBeTruthy();

  // The fenced block mounts a real CodeMirror surface (read-only wrapper).
  expect(container.querySelector('.matrix-editor-wrapper')).toBeTruthy();
  expect(container.querySelector('.cm-editor')).toBeTruthy();

  // The code text lands inside the editor; the ``` fence + lang line are stripped.
  expect(container.querySelector('.cm-content').textContent).toContain('def add(a, b):');
  expect(container.textContent).not.toContain('```');
});

test('markdown fences and .md files open in the same CodeMirror editor', () => {
  const md = ['Notes:', '```markdown', '# Title', 'A markdown file body.', '```'].join('\n');
  const { container } = render(<CoordinatorBody text={md} />);
  expect(container.querySelector('.cm-editor')).toBeTruthy();
  expect(container.querySelector('.matrix-editor-toolbar__lang').textContent).toBe('markdown');
  expect(container.querySelector('.cm-content').textContent).toContain('# Title');

  const file = ['```text filename=README.md', '# Readme', 'Session notes live here.', '```'].join('\n');
  const view = render(<CoordinatorBody text={file} />);
  expect(view.container.querySelector('.cm-editor')).toBeTruthy();
  expect(view.container.querySelector('.matrix-editor-toolbar__lang').textContent).toBe('markdown');
  expect(view.container.querySelector('.cm-content').textContent).toContain('# Readme');
});

test('a code file still opens in CodeMirror with its language', () => {
  const file = ['```python filename=app.py', 'print("ok")', '```'].join('\n');
  const { container } = render(<CoordinatorBody text={file} />);
  expect(container.querySelector('.cm-editor')).toBeTruthy();
  expect(container.querySelector('.matrix-editor-toolbar__lang').textContent).toBe('python');
  expect(container.querySelector('.cm-content').textContent).toContain('print("ok")');
});

test('an unterminated fence falls back to prose instead of rendering an editor', () => {
  const { container } = render(<CoordinatorBody text={'start ```python\nnot closed'} />);
  // No closing fence → no editor, tail shown as prose.
  expect(container.querySelector('.cm-editor')).toBeNull();
  expect(screen.getByText(/not closed/)).toBeTruthy();
});
