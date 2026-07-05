import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [
  { id: 'lead', name: 'Lead', model: 'claude-3-5-sonnet', role: 'Plan', backend: 'llamacpp' },
  { id: 'coder', name: 'Coder', model: 'qwen2.5-coder', role: 'Write code', backend: 'mlx' },
];

function renderWorkspace(props = {}) {
  return render(
    <Workspace patternName="Router" agents={agents} onConfigure={() => {}} {...props} />,
  );
}

const openAgents = () => fireEvent.click(screen.getByRole('tab', { name: /Agents/i }));
const rows = (c) => c.querySelectorAll('.cf-agentrow');

test('Agents tab shows Active Agents with a row + cache bar per agent', () => {
  const { container } = renderWorkspace();
  openAgents();
  expect(screen.getByText('Active Agents')).toBeTruthy();
  expect(rows(container)).toHaveLength(agents.length);
  expect(screen.getByText('Lead')).toBeTruthy();
  expect(screen.getByText('qwen2.5-coder')).toBeTruthy();
  // A colored fill bar renders per row.
  expect(container.querySelectorAll('.cf-bar__fill')).toHaveLength(agents.length);
});

test('cache label reflects each agent backend (KV / MLX / vLLM)', () => {
  const { container } = renderWorkspace({
    activeAgents: [
      { name: 'a-llama', model: 'm', role: 'r', backend: 'llama' },
      { name: 'a-mlx', model: 'm', role: 'r', backend: 'mlx' },
      { name: 'a-vllm', model: 'm', role: 'r', backend: 'vllm' },
    ],
  });
  openAgents();
  const [r1, r2, r3] = rows(container);
  expect(within(r1).getByText('KV CACHE')).toBeTruthy();
  expect(within(r2).getByText('MLX CACHE')).toBeTruthy();
  expect(within(r3).getByText('vLLM CACHE')).toBeTruthy();
});

test('live kvReadings drive the cache percentage (matched by names)', () => {
  const { container } = renderWorkspace({
    activeAgents: [{ name: 'scout', model: 'gemma', engine: 'mlx' }],
    kvReadings: [{ port: 8080, ok: true, backend: 'mlx', names: ['scout'], usage: 0.83 }],
  });
  openAgents();
  const row = rows(container)[0];
  expect(within(row).getByText('MLX CACHE')).toBeTruthy();
  expect(within(row).getByText('83%')).toBeTruthy();
});

test('search filters the agent list', () => {
  const { container } = renderWorkspace();
  openAgents();
  expect(rows(container)).toHaveLength(2);
  fireEvent.change(screen.getByLabelText(/Search agents/i), { target: { value: 'coder' } });
  expect(rows(container)).toHaveLength(1);
  expect(screen.getByText('Coder')).toBeTruthy();
});
