import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

async function toWorkspace() {
  render(<ToastProvider><CoordinatorLayout online activeAgents={[]} hostMemory={{ ok: true, used_gb: 1, total_gb: 64 }} /></ToastProvider>);
  await waitFor(() => expect(swarmApi.fetchSwarmConfig).toHaveBeenCalled());
  fireEvent.click(screen.getAllByRole('radio')[0]);
  await waitFor(() => b(/Workspace Prompt/i));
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
  const { rerender } = render(<ToastProvider><CoordinatorLayout online activeAgents={[]} hostMemory={{ ok: true, used_gb: 1, total_gb: 64 }} /></ToastProvider>);
  await waitFor(() => expect(swarmApi.fetchSwarmConfig).toHaveBeenCalled());
  fireEvent.click(screen.getAllByRole('radio')[0]);
  await waitFor(() => b(/Workspace Prompt/i));
  fireEvent.click(b(/Workspace Prompt/i));
  await waitFor(() => b(/Launch Agent Swarm/i));

  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(swarmApi.configureSwarm).toHaveBeenCalledTimes(1));
  fireEvent.click(b(/Shutdown Agent Swarm/i));
  await waitFor(() => expect(configureApi.shutdownSwarm).toHaveBeenCalledTimes(1));

  // the swarm is down: the app's poller flips `online` false
  rerender(<ToastProvider><CoordinatorLayout online={false} activeAgents={[]} hostMemory={{ ok: true, used_gb: 1, total_gb: 64 }} /></ToastProvider>);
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

test('a launch that deployed nothing must not gray the button out', async () => {
  // swarm-config carries no agents[] roster -> useCoordinatorWiring skips the
  // deploy entirely and returns { deployed:false, error:null }. The wizard still
  // has its built-in demo roster, so Launch is clickable -- but nothing reached
  // the proxy, so the button must NOT latch as "launched".
  swarmApi.fetchSwarmConfig.mockResolvedValue({});
  await toWorkspace();
  fireEvent.click(b(/Launch Agent Swarm/i));
  await waitFor(() => expect(b(/Launch Agent Swarm/i).disabled).toBe(false));
  expect(swarmApi.configureSwarm).not.toHaveBeenCalled();
});
