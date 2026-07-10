import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import PatternPicker from './PatternPicker';

// The routing popup fetches each base mode's allow-list; stub it so these tests
// exercise topology reachability without a network call (empty list => no
// allow-list restriction).
jest.mock('../../api/modesApi', () => ({
  fetchModeAgents: jest.fn(() => Promise.resolve({ agents: [], synthesizer: null, edges: [] })),
}));

test('selecting a pattern opens the routing popup and reports the choice', () => {
  const onSelect = jest.fn();
  render(<PatternPicker selected={null} onSelect={onSelect} onNext={() => {}} />);

  fireEvent.click(screen.getByRole('radio', { name: /Parallel Swarm/i }));

  // choice still bubbles up to the wizard
  expect(onSelect).toHaveBeenCalledWith('swarm');
  // popup opens with the flat-mode warning that swarm DOES reach the scouts
  const dialog = screen.getByRole('dialog');
  expect(dialog).toBeTruthy();
  expect(screen.getByText(/Routes to scout \/ mlx-scout/i)).toBeTruthy();
});

test('popup flags a roster agent left unreachable by the live graph', () => {
  const agents = [
    { id: 'lead', name: 'Lead' },
    { id: 'ghost', name: 'Ghost' },
  ];
  // A graph that wires only lead→(self-less) — ghost has no edge.
  const edges = [{ from: 'lead', to: 'lead2' }];
  render(
    <PatternPicker
      selected={null}
      onSelect={() => {}}
      onNext={() => {}}
      agents={agents}
      edges={edges}
    />,
  );
  fireEvent.click(screen.getByRole('radio', { name: /Orchestrator/i }));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByText(/1 agent unreachable/i)).toBeTruthy();
});

test('dismissing the popup keeps it from re-showing without a new selection', () => {
  render(<PatternPicker selected={null} onSelect={() => {}} onNext={() => {}} />);
  fireEvent.click(screen.getByRole('radio', { name: /Orchestrator/i }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Got it/i }));
  expect(screen.queryByRole('dialog')).toBeNull();
});
