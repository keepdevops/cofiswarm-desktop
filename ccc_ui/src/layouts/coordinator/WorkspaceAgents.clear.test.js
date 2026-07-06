import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import WorkspaceAgents from './WorkspaceAgents';

jest.mock('../../api/swarmApi', () => ({ clearKvCache: jest.fn() }));
// eslint-disable-next-line import/first
import { clearKvCache } from '../../api/swarmApi';

const roster = [{ id: 'lead', name: 'Lead', model: 'qwen2.5-coder', role: 'Plan', backend: 'llama' }];

beforeEach(() => clearKvCache.mockReset());

test('Clear KV cache button calls the API and shows success feedback', async () => {
  clearKvCache.mockResolvedValue({ Lead: 'cleared' });
  render(<WorkspaceAgents roster={roster} kvReadings={[]} />);
  const btn = screen.getByRole('button', { name: /Clear KV cache/i });
  fireEvent.click(btn);
  expect(clearKvCache).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole('button', { name: /Cleared/i })).toBeTruthy());
});

test('clear failure surfaces a retry state', async () => {
  clearKvCache.mockRejectedValue(new Error('boom'));
  const err = jest.spyOn(console, 'error').mockImplementation(() => {});
  render(<WorkspaceAgents roster={roster} kvReadings={[]} />);
  fireEvent.click(screen.getByRole('button', { name: /Clear KV cache/i }));
  await waitFor(() => expect(screen.getByRole('button', { name: /Failed/i })).toBeTruthy());
  err.mockRestore();
});
