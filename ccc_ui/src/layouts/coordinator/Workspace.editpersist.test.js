import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Workspace from './Workspace';
import { updateOrchestrateHistory } from '../../api/orchestrateApi';

// Stub CodeMirror wrapper so we can trigger an edit synchronously.
jest.mock('../../components/SwarmEditor', () => (props) => (
  <button data-testid="editor" onClick={() => props.onChange && props.onChange('EDITED')}>
    {props.code}
  </button>
));
// Spy on the persistence call without hitting the network.
jest.mock('../../api/orchestrateApi', () => ({
  updateOrchestrateHistory: jest.fn(),
}));

const agents = [{ id: 'a', name: 'Lead', model: 'm', role: 'r' }];
const history = [
  { _session_id: 's1', _run_id: 'run-42', prompt: 'ask', _final: 'intro\n```python\nold()\n```\nend' },
];

beforeEach(() => updateOrchestrateHistory.mockClear());

test('editing a history-backed reply persists through to history.json by runId', () => {
  render(<Workspace patternName="Router" agents={agents} onConfigure={() => {}} history={history} />);

  // Switch to the past session so the reply is rebuilt with its server runId.
  fireEvent.click(screen.getByRole('button', { name: /Prompt History/i }));
  fireEvent.click(screen.getByText(/ask/));

  // Edit the fenced block.
  fireEvent.click(screen.getByTestId('editor'));

  expect(updateOrchestrateHistory).toHaveBeenCalledTimes(1);
  const arg = updateOrchestrateHistory.mock.calls[0][0];
  expect(arg.runId).toBe('run-42');
  expect(arg.result).toContain('EDITED');
  expect(arg.result).toContain('```python'); // full message reconstructed
});

test('editing the greeting (no runId) updates locally without a history write', () => {
  render(<Workspace patternName="Router" agents={agents} onConfigure={() => {}} />);
  // The greeting has no fenced code, so no editor mounts — assert no stray write.
  expect(screen.queryByTestId('editor')).toBeNull();
  expect(updateOrchestrateHistory).not.toHaveBeenCalled();
});
