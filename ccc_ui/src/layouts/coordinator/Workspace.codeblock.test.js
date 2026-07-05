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

test('an unterminated fence falls back to prose instead of rendering an editor', () => {
  const { container } = render(<CoordinatorBody text={'start ```python\nnot closed'} />);
  // No closing fence → no editor, tail shown as prose.
  expect(container.querySelector('.cm-editor')).toBeNull();
  expect(screen.getByText(/not closed/)).toBeTruthy();
});
