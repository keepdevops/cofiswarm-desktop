import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import Workspace from './Workspace';
import { mockHostNavigator } from '../../utils/hostPlatform';

const LINUX = {
  platform: 'Linux x86_64',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
};
const DARWIN = {
  platform: 'MacIntel',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15',
};

afterEach(() => mockHostNavigator(null));

const agents = [
  { id: 'lead', name: 'Lead', model: 'claude-3-5-sonnet', role: 'Plan', backend: 'llamacpp' },
  { id: 'coder', name: 'Coder', model: 'qwen2.5-coder', role: 'Write code', backend: 'mlx' },
];

function renderWorkspace(props = {}) {
  return render(
    <Workspace patternName="Router" agents={agents} onConfigure={() => {}} {...props} />,
  );
}

const openAgents = () => fireEvent.click(screen.getByRole('tab', { name: /Statistics/i }));
const rows = (c) => c.querySelectorAll('.cf-agentrow');

test('Agents tab shows Active Agents with a row + cache bar per agent', () => {
  const { container } = renderWorkspace();
  openAgents();
  expect(screen.getByText('Active Agents')).toBeTruthy();
  expect(rows(container)).toHaveLength(agents.length);
  expect(screen.getByText('Lead')).toBeTruthy();
  expect(screen.getByText('qwen2.5-coder')).toBeTruthy();
  // A colored fill bar renders per row (scoped to the list — the pinned
  // per-backend CacheSummary above the list has its own bars).
  expect(container.querySelectorAll('.cf-agents__list .cf-bar__fill')).toHaveLength(agents.length);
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

test('expanding an agent row reveals a running-history chart', () => {
  const kvHistory = new Map([[8080, {
    samples: [
      { t: 1000, usage: 40, tps: 10 },
      { t: 2000, usage: 55, tps: 20 },
      { t: 3000, usage: 60, tps: 15 },
    ],
    lastAt: 3000, lastRaw: null,
  }]]);
  const { container } = renderWorkspace({
    activeAgents: [{ name: 'scout', model: 'gemma', engine: 'mlx' }],
    kvReadings: [{ port: 8080, ok: true, backend: 'mlx', names: ['scout'], usage: 0.6 }],
    kvHistory,
  });
  openAgents();
  const row = rows(container)[0];
  // Chart is collapsed until the row's History toggle is clicked.
  expect(within(row).queryByRole('img', { name: /history/i })).toBeNull();
  fireEvent.click(within(row).getByRole('button', { name: /History/i }));
  // Now the two-series chart SVG renders (≥2 buffered points → not the empty state).
  expect(within(row).getByRole('img', { name: /Cache usage and .* history/i })).toBeTruthy();
});

test('Linux Statistics omits the MLX cache family card but keeps an mlx agent row honest', () => {
  mockHostNavigator(LINUX);
  const { container } = renderWorkspace({
    activeAgents: [
      { name: 'a-llama', model: 'm', role: 'r', backend: 'llama' },
      { name: 'a-mlx', model: 'm', role: 'r', backend: 'mlx' },
    ],
  });
  openAgents();
  const sum = container.querySelector('.cf-cachesum');
  expect(within(sum).queryByText('MLX CACHE')).toBeNull();
  expect(within(sum).getByText('KV CACHE')).toBeTruthy();
  expect(within(sum).getByText('vLLM CACHE')).toBeTruthy();
  const [, r2] = rows(container);
  expect(within(r2).getByText('MLX CACHE')).toBeTruthy();
});

test('Darwin Statistics still shows the MLX cache family card', () => {
  mockHostNavigator(DARWIN);
  const { container } = renderWorkspace();
  openAgents();
  const sum = container.querySelector('.cf-cachesum');
  expect(within(sum).getByText('MLX CACHE')).toBeTruthy();
});

test('search filters the agent list', () => {
  const { container } = renderWorkspace();
  openAgents();
  expect(rows(container)).toHaveLength(2);
  fireEvent.change(screen.getByLabelText(/Search agents/i), { target: { value: 'coder' } });
  expect(rows(container)).toHaveLength(1);
  expect(screen.getByText('Coder')).toBeTruthy();
});
