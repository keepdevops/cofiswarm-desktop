import React from 'react';
import { render, screen } from '@testing-library/react';
import EditAgentModal from './EditAgentModal';
import { mockHostNavigator } from '../../utils/hostPlatform';

const LINUX = {
  platform: 'Linux x86_64',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
};
const DARWIN = {
  platform: 'MacIntel',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15',
};

const llamaAgent = {
  id: 'n1', name: 'Lead', model: '/m/llama.gguf', role: 'plan', backend: 'llama',
};
const mlxAgent = {
  id: 'n2', name: 'Scout', model: '/m/mlx-dir', role: 'scan', backend: 'mlx',
};
const models = [
  { name: 'Llama', path: '/m/llama.gguf', backend: 'llama' },
  { name: 'MLX-8B', path: '/m/mlx-dir', backend: 'mlx' },
  { name: 'Other-MLX', path: '/m/other-mlx', backend: 'mlx' },
];

afterEach(() => mockHostNavigator(null));

test('Linux edit modal omits MLX unless the agent already uses it', () => {
  mockHostNavigator(LINUX);
  render(<EditAgentModal agent={llamaAgent} models={models} onSave={() => {}} onCancel={() => {}} />);
  expect(screen.queryByText('MLX')).toBeNull();
  expect(screen.queryByText('Other-MLX')).toBeNull();
  expect(screen.getByText(/llama\.cpp/)).toBeTruthy();
  expect(screen.getByText('vLLM')).toBeTruthy();
});

test('Linux edit modal keeps MLX visible for an existing mlx agent', () => {
  mockHostNavigator(LINUX);
  render(<EditAgentModal agent={mlxAgent} models={models} onSave={() => {}} onCancel={() => {}} />);
  expect(screen.getByText('MLX')).toBeTruthy();
  expect(screen.getByText('MLX-8B')).toBeTruthy();
  expect(screen.queryByText('Other-MLX')).toBeNull();
});

test('Darwin edit modal still offers MLX', () => {
  mockHostNavigator(DARWIN);
  render(<EditAgentModal agent={llamaAgent} models={models} onSave={() => {}} onCancel={() => {}} />);
  expect(screen.getByText('MLX')).toBeTruthy();
  expect(screen.getByText('Other-MLX')).toBeTruthy();
});
