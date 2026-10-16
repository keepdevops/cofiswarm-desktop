import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import CoordinatorLayout from './CoordinatorLayout';
import { ToastProvider } from '../../components/ToastManager';
import * as swarmApi from '../../api/swarmApi';
import * as configureApi from '../../api/configureApi';
import * as modesApi from '../../api/modesApi';
import * as graphsApi from '../../api/graphsApi';

jest.mock('../../api/swarmApi');
jest.mock('../../api/configureApi');
jest.mock('../../api/modesApi');
jest.mock('../../api/graphsApi');

const ROLES = [
  { name: 'Lead', model: '/models/a.gguf', engine: 'llama', backend: 'llama', context: 4096 },
  { name: 'Coder', model: '/models/a.gguf', engine: 'llama', backend: 'llama', context: 4096 },
];

beforeEach(() => {
  swarmApi.fetchSwarmConfig.mockResolvedValue({ agents: ROLES });
  swarmApi.fetchModels.mockResolvedValue([{ name: 'a', path: '/models/a.gguf', backend: 'llama' }]);
  swarmApi.fetchAgents.mockResolvedValue(ROLES.map(r => ({ name: r.name, model: r.model, engine: 'llama' })));
  swarmApi.configureSwarm.mockResolvedValue({ ok: true });
  swarmApi.fetchLogs.mockResolvedValue({ logs: [] });
  swarmApi.fetchConfigureStatus.mockResolvedValue({});
  configureApi.shutdownSwarm.mockResolvedValue({ ok: true });
  configureApi.fetchSwarmStatus.mockResolvedValue({ online: true });
  swarmApi.fetchSwarmStatus?.mockResolvedValue?.({ online: true });
  graphsApi.fetchGraphPresets.mockResolvedValue([]);
  graphsApi.fetchGraphPreset.mockResolvedValue(null);
  graphsApi.saveGraphPreset.mockResolvedValue({});
  graphsApi.deleteGraphPreset.mockResolvedValue({});
});

const b = (re) => screen.getByRole('button', { name: re });

const layout = (online = true) => (
  <ToastProvider>
    <CoordinatorLayout online={online} activeAgents={[]} hostMemory={{ ok: true, used_gb: 1, total_gb: 64 }} />
  </ToastProvider>
);

async function settleConfigure() {
  await waitFor(() => expect(swarmApi.fetchSwarmConfig).toHaveBeenCalled());
  await waitFor(() => expect(b(/Workspace Prompt/i).disabled).toBe(false));
}

async function toWorkspace() {
  render(layout());
  await settleConfigure();
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(b(/Workspace Prompt/i));
  await waitFor(() => b(/Launch Agent Swarm/i));
}

test('Launch -> Shutdown -> Launch actually redeploys', async () => {
  await toWorkspace();

  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(b(/Launch Agent Swarm/i).disabled).toBe(true));

  fireEvent.click(b(/Shutdown Agent Swarm/i));
  await waitFor(() => expect(configureApi.shutdownSwarm).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(b(/Launch Agent Swarm/i).disabled).toBe(false));

  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(2));
});

test('Launch stays usable after shutdown even once the coordinator reads OFFLINE', async () => {
  const { rerender } = render(layout());
  await settleConfigure();
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(b(/Workspace Prompt/i));
  await waitFor(() => b(/Launch Agent Swarm/i));

  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(1));
  fireEvent.click(b(/Shutdown Agent Swarm/i));
  await waitFor(() => expect(configureApi.shutdownSwarm).toHaveBeenCalledTimes(1));

  // the swarm is down: the app's poller flips `online` false
  rerender(layout(false));
  await waitFor(() => expect(b(/Launch Agent Swarm/i).disabled).toBe(false));
  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(2));
});

test('a failed shutdown must not permanently disable Launch', async () => {
  configureApi.shutdownSwarm.mockRejectedValue(new Error('proxy 500'));
  await toWorkspace();
  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(1));
  fireEvent.click(b(/Shutdown Agent Swarm/i));
  await waitFor(() => expect(screen.getByText(/Shutdown error/i)).toBeTruthy());
  expect(b(/Launch Agent Swarm/i).disabled).toBe(false);
});

test('a failed deploy leaves Launch clickable so the user can retry', async () => {
  // Simulates every "skipped / cancelled" deploy path (OOM confirm cancelled,
  // in-flight guard, empty roster): runDeploy returns a non-ok with no error.
  swarmApi.configureSwarm.mockRejectedValue(Object.assign(new Error('boom'), { failedPorts: [] }));
  await toWorkspace();
  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(b(/Launch Agent Swarm/i).disabled).toBe(false));
});

test('online configure waits for the live roster before rendering it', async () => {
  let resolveConfig;
  swarmApi.fetchSwarmConfig.mockReturnValue(new Promise((resolve) => { resolveConfig = resolve; }));
  render(layout());

  expect(screen.queryByText(/Launch is blocked/i)).toBeNull();
  expect(screen.getByText(/Loading roster/i)).toBeTruthy();

  await act(async () => { resolveConfig({ agents: ROLES }); });

  await waitFor(() => expect(screen.getAllByText('Lead').length).toBeGreaterThan(0));
  expect(screen.getAllByText('Coder').length).toBeGreaterThan(0);
  expect(screen.queryByText(/Launch is blocked/i)).toBeNull();
  expect(screen.queryByText(/Loading roster/i)).toBeNull();
  expect(document.querySelectorAll('path.cf-edge').length).toBeGreaterThan(0);
});

test('a late pattern restore does not replace a roster the user already changed', async () => {
  const queued = [];
  graphsApi.fetchGraphPreset.mockImplementation((name) => new Promise((resolve) => {
    queued.push({ name, resolve });
  }));
  render(layout());
  await waitFor(() => expect(screen.getAllByText('Lead').length).toBeGreaterThan(0));

  fireEvent.click(screen.getByRole('radio', { name: /Fan-Out/i }));
  fireEvent.click(screen.getByRole('radio', { name: /Sequential Pipeline/i }));
  const fanout = queued.find((q) => q.name === 'pattern:fanout');
  expect(fanout).toBeTruthy();

  await act(async () => {
    fanout.resolve({
      nodes: [{ name: 'Ghost', model: '/models/a.gguf', x: 1, y: 1 }],
      edges: [],
    });
  });

  expect(screen.queryAllByText('Ghost')).toHaveLength(0);
  expect(screen.getAllByText('Lead').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Coder').length).toBeGreaterThan(0);
});

test('the saved-graph list stays neutral until the first refresh settles', async () => {
  let resolveGraphs;
  graphsApi.fetchGraphPresets.mockReturnValue(new Promise((resolve) => { resolveGraphs = resolve; }));
  render(layout());
  await waitFor(() => expect(screen.getAllByText('Lead').length).toBeGreaterThan(0));

  const select = screen.getByTitle('Load a saved graph');
  expect(select.textContent).not.toMatch(/No saved graphs/);
  expect(select.textContent).toMatch(/Loading/);

  await act(async () => { resolveGraphs([{ name: 'kept' }]); });
  await waitFor(() => expect(screen.getByRole('option', { name: 'kept' })).toBeTruthy());
  expect(screen.getByTitle('Load a saved graph').textContent).not.toMatch(/No saved graphs/);
});
