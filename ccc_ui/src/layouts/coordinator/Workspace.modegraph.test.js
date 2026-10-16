/**
 * Switching the Orchestration dropdown redraws Message pathways from the new
 * mode's coordinator config, not the Configure canvas Launch deployed.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import Workspace from './Workspace';
import { fetchModeAgents } from '../../api/modesApi';

jest.mock('../../api/modesApi', () => ({ fetchModeAgents: jest.fn() }));

const agents = [{ id: 'lead', name: 'lead' }, { id: 'coder', name: 'coder' }];
const canvasEdges = [{ id: 't:lead->coder', from: 'lead', to: 'coder' }];
const modes = [
  { name: 'graph-fanout', kind: 'graph', base_mode: 'flat' },
  { name: 'flat', kind: 'builtin', description: 'All agents respond in parallel' },
];
const renderWs = (activeMode) => render(
  <Workspace patternName="Fan-out" agents={agents} edges={canvasEdges} online
    modes={modes} activeMode={activeMode} onConfigure={() => {}} />);

afterEach(() => jest.resetAllMocks());

test('switching to flat drops the drawn edge and shows the mode caption', async () => {
  fetchModeAgents.mockResolvedValue({ agents: ['lead', 'coder'], edges: [] });
  const { rerender, container } = renderWs('graph-fanout');
  await waitFor(() => expect(fetchModeAgents).toHaveBeenCalledWith('graph-fanout'));
  rerender(
    <Workspace patternName="Fan-out" agents={agents} edges={canvasEdges} online
      modes={modes} activeMode="flat" onConfigure={() => {}} />);
  await waitFor(() => expect(screen.getByText('All agents respond in parallel')).toBeTruthy());
  expect(fetchModeAgents).toHaveBeenCalledWith('flat');
  expect(container.querySelectorAll('.cf-edge').length).toBe(0);
});

test('a failed topology fetch keeps the canvas and logs it', async () => {
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  fetchModeAgents.mockRejectedValue(new Error('503'));
  renderWs('flat');
  await waitFor(() => expect(spy).toHaveBeenCalledWith(
    expect.stringMatching(/useModeGraph: loading the "flat" topology failed/), expect.any(Error)));
  expect(screen.queryByText('All agents respond in parallel')).toBeNull();
  spy.mockRestore();
});
