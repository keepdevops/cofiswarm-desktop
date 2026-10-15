/**
 * OrchestrationBar — the Workspace's mode switcher and the role pickers for the
 * Python modes that take named roles (critic_debate, speculative,
 * tree_of_thought). Without it the UI had no way to reach a Python mode, and
 * those modes always ran on roster order.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import OrchestrationBar, { ROLE_KEYS } from './OrchestrationBar';

const modes = [
  { name: 'flat', kind: 'builtin', backend: 'cpp' },
  { name: 'graph-fanout', kind: 'graph', backend: 'cpp' },
  { name: 'critic_debate', backend: 'python' },
  { name: 'speculative', backend: 'python' },
  { name: 'map_reduce', backend: 'python' },
];
const agents = [{ name: 'architect' }, { name: 'reviewer' }, { name: 'tester' }];

function setup(props = {}) {
  const onModeChange = props.onModeChange || jest.fn().mockResolvedValue(true);
  const onParamsChange = props.onParamsChange || jest.fn();
  const utils = render(
    <OrchestrationBar modes={modes} activeMode="flat" activeAgents={agents}
      onModeChange={onModeChange} onParamsChange={onParamsChange} {...props} />,
  );
  return { ...utils, onModeChange, onParamsChange };
}

afterEach(() => jest.restoreAllMocks());

test('lists every mode and shows the active one', () => {
  setup();
  const select = screen.getByLabelText('Orchestration mode');
  expect(select.value).toBe('flat');
  expect([...select.options].map((o) => o.value))
    .toEqual(['flat', 'graph-fanout', 'critic_debate', 'speculative', 'map_reduce']);
});

test('no role pickers for modes without named roles', () => {
  setup({ activeMode: 'map_reduce' });
  expect(screen.queryByLabelText(/Generator|Drafter/)).toBeNull();
});

test('critic_debate shows generator/critic defaulting to roster order', () => {
  const { onParamsChange } = setup({ activeMode: 'critic_debate' });
  expect(screen.getByLabelText('Generator').value).toBe('architect');
  expect(screen.getByLabelText('Critic').value).toBe('reviewer');
  expect(onParamsChange).toHaveBeenLastCalledWith({ generator: 'architect', critic: 'reviewer' });
});

test('picking a role reports the new params', () => {
  const { onParamsChange } = setup({ activeMode: 'speculative' });
  fireEvent.change(screen.getByLabelText('Verifier'), { target: { value: 'tester' } });
  expect(onParamsChange).toHaveBeenLastCalledWith({ drafter: 'architect', verifier: 'tester' });
});

test('roles are remembered per mode', () => {
  const { rerender, onModeChange, onParamsChange } = setup({ activeMode: 'critic_debate' });
  fireEvent.change(screen.getByLabelText('Critic'), { target: { value: 'tester' } });
  const props = { modes, activeAgents: agents, onModeChange, onParamsChange };
  rerender(<OrchestrationBar {...props} activeMode="flat" />);
  rerender(<OrchestrationBar {...props} activeMode="critic_debate" />);
  expect(screen.getByLabelText('Critic').value).toBe('tester');
});

test('modes without roles report empty params', () => {
  const { onParamsChange } = setup({ activeMode: 'flat' });
  expect(onParamsChange).toHaveBeenLastCalledWith({});
});

test('choosing a mode calls onModeChange', async () => {
  const { onModeChange } = setup();
  fireEvent.change(screen.getByLabelText('Orchestration mode'), { target: { value: 'critic_debate' } });
  await waitFor(() => expect(onModeChange).toHaveBeenCalledWith('critic_debate'));
});

test('a failed switch is shown and logged', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  setup({ onModeChange: jest.fn().mockResolvedValue(false) });
  fireEvent.change(screen.getByLabelText('Orchestration mode'), { target: { value: 'speculative' } });
  expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't switch to speculative/);
  expect(console.error).toHaveBeenCalled();
  expect(screen.getByLabelText('Orchestration mode').value).toBe('flat');
});

test('no live agents disables the role pickers and sends no roles', () => {
  const { onParamsChange } = setup({ activeMode: 'critic_debate', activeAgents: [] });
  expect(screen.getByLabelText('Generator').disabled).toBe(true);
  expect(onParamsChange).toHaveBeenLastCalledWith({});
});

test('tree_of_thought shows generator/scorer defaulting to roster order', () => {
  const { onParamsChange } = setup({ activeMode: 'tree_of_thought' });
  expect(screen.getByLabelText('Generator').value).toBe('architect');
  expect(screen.getByLabelText('Scorer').value).toBe('reviewer');
  expect(onParamsChange).toHaveBeenLastCalledWith({ generator: 'architect', scorer: 'reviewer' });
});

test('role keys cover exactly the role-taking modes', () => {
  expect(Object.keys(ROLE_KEYS).sort()).toEqual(['critic_debate', 'speculative', 'tree_of_thought']);
});
