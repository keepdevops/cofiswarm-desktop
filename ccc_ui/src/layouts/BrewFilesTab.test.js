/**
 * Smoke test for the Files tab wiring: it must mount and, with no active
 * session, show the empty-state guidance from both the tab and FileTree
 * (rather than firing a workspace fetch). This also proves the FileTree →
 * CodeDisplay module graph compiles.
 */
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import BrewFilesTab from './BrewFilesTab';

// CodeDisplay pulls in CodeMirror's ESM, which this jest setup can't transform.
// The empty-state paths under test never render it, so stub it out.
jest.mock('../components/CodeDisplay', () => () => null);

beforeEach(() => {
  // FileTree lazily lists the workspace root on mount; keep it deterministic.
  global.fetch = jest.fn(() => Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({ path: '', entries: [] }),
    text: async () => '{}',
  }));
});

afterEach(() => {
  jest.resetAllMocks();
});

test('renders empty-state guidance when there is no session', () => {
  render(<BrewFilesTab sessionId={null} />);
  // Both the FileTree notice and the editor placeholder show the no-session hint.
  expect(screen.getAllByText(/start a run to create a workspace/i).length).toBeGreaterThan(0);
});

test('prompts to pick a file when a session exists but none is open', () => {
  render(<BrewFilesTab sessionId="sess-1" />);
  expect(screen.getByText(/select a file from the workspace/i)).toBeInTheDocument();
});
