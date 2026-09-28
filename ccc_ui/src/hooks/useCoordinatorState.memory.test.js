import { renderHook, waitFor } from '@testing-library/react';
import { useCoordinatorState } from './useCoordinatorState';
import { fetchHostMemory } from '../api/swarmApi';

jest.mock('../api/swarmApi', () => ({
  fetchAgents: jest.fn().mockResolvedValue([]),
  fetchKvPressure: jest.fn().mockResolvedValue({}),
  fetchModels: jest.fn().mockResolvedValue([]),
  fetchSwarmConfig: jest.fn().mockResolvedValue(null),
  fetchModes: jest.fn().mockResolvedValue([]),
  fetchHostMemory: jest.fn(),
  setActiveMode: jest.fn(),
}));
jest.mock('../api/agentsApi', () => ({ fetchModeAgents: jest.fn().mockResolvedValue({}) }));

// /api/memory is served by the proxy, not the coordinator. Gating the poll on
// coordinator health deadlocked first launch: no reading → the risk gate assumed
// a 12 GB host → launch blocked → the coordinator never came up to unblock it.
describe('useCoordinatorState host memory', () => {
  beforeEach(() => {
    fetchHostMemory.mockResolvedValue({ ok: true, total_gb: 36, used_gb: 14.6, free_gb: 21.4 });
  });

  it('reads host memory while the coordinator is offline', async () => {
    const { result, unmount } = renderHook(() => useCoordinatorState(false));
    await waitFor(() => expect(result.current.hostMemory?.total_gb).toBe(36));
    unmount();
  });
});
