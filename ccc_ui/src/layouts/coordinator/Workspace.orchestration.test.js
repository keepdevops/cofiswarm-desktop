/**
 * Workspace ↔ OrchestrationBar wiring: the roles picked in the bar travel with
 * the next prompt as `modeParams` (useSubmitHandlers forwards them to the
 * Python sidecar); modes without roles keep sending no options.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [{ id: 'a', name: 'Lead', model: 'm', role: 'r' }];
const modes = [
  { name: 'flat', kind: 'builtin' },
  { name: 'critic_debate', backend: 'python' },
  { name: 'tree_of_thought', backend: 'python' },
];
const live = [{ name: 'architect' }, { name: 'reviewer' }, { name: 'tester' }];

function sendPrompt(text = 'hi') {
  fireEvent.change(screen.getByPlaceholderText(/Ask the coordinator/i), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: /Send/i }));
}

function renderWs(props) {
  const onSubmit = jest.fn();
  render(<Workspace patternName="Swarm" agents={agents} onConfigure={() => {}}
    modes={modes} activeAgents={live} onModeChange={jest.fn()} onSubmit={onSubmit} {...props} />);
  return onSubmit;
}

test('critic_debate sends the picked roles as modeParams', () => {
  const onSubmit = renderWs({ activeMode: 'critic_debate' });
  fireEvent.change(screen.getByLabelText('Critic'), { target: { value: 'tester' } });
  sendPrompt('review this');
  expect(onSubmit).toHaveBeenCalledWith('review this', 0.7,
    { modeParams: { generator: 'architect', critic: 'tester' } });
});

test('tree_of_thought sends generator and scorer as modeParams', () => {
  const onSubmit = renderWs({ activeMode: 'tree_of_thought' });
  fireEvent.change(screen.getByLabelText('Scorer'), { target: { value: 'tester' } });
  sendPrompt('branch this');
  expect(onSubmit).toHaveBeenCalledWith('branch this', 0.7,
    { modeParams: { generator: 'architect', scorer: 'tester' } });
});

test('a mode without roles sends no options', () => {
  const onSubmit = renderWs({ activeMode: 'flat' });
  sendPrompt('hello');
  expect(onSubmit).toHaveBeenCalledWith('hello', 0.7, {});
});

test('the bar is shown in the Workspace', () => {
  renderWs({ activeMode: 'flat' });
  expect(screen.getByLabelText('Orchestration mode').value).toBe('flat');
});
