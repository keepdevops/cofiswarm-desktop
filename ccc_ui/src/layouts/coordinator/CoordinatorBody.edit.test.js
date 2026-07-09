import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import CoordinatorBody from './CoordinatorBody';

// Stub the heavy CodeMirror wrapper: expose a button that fires onChange with a
// fixed edited body, plus a data attr so we can assert read-only vs editable.
// This isolates CoordinatorBody's fence reconstruction from the editor itself.
jest.mock('../../components/SwarmEditor', () => (props) => (
  <button
    data-testid="editor"
    data-has-onchange={props.onChange ? 'yes' : 'no'}
    onClick={() => props.onChange && props.onChange('EDITED_BODY')}
  >
    {props.code}
  </button>
));

const REPLY = [
  'Here is the fix:',
  '```python',
  'def add(a, b):',
  '    return a + b',
  '```',
  'done.',
].join('\n');

test('editing a fenced block reconstructs the full message and lifts it via onEdit', () => {
  const onEdit = jest.fn();
  render(<CoordinatorBody text={REPLY} messageId="m1" onEdit={onEdit} />);

  fireEvent.click(screen.getByTestId('editor'));

  expect(onEdit).toHaveBeenCalledTimes(1);
  const [id, newText] = onEdit.mock.calls[0];
  expect(id).toBe('m1');
  // Prose on both sides survives; the language hint line is preserved; only the
  // code body is swapped; the ``` fences are intact.
  expect(newText).toContain('Here is the fix:');
  expect(newText).toContain('done.');
  expect(newText).toContain('```python');
  expect(newText).toContain('EDITED_BODY');
  expect(newText).not.toContain('def add(a, b):');
  // Re-parsing the reconstructed text yields exactly one code block again.
  expect(newText.split('```').length).toBe(3);
});

test('without onEdit the editor is mounted read-only (no onChange handler)', () => {
  render(<CoordinatorBody text={REPLY} />);
  expect(screen.getByTestId('editor').getAttribute('data-has-onchange')).toBe('no');
});
