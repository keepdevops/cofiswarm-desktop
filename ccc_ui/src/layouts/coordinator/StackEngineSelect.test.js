import React from 'react';
import { render, screen } from '@testing-library/react';
import StackEngineSelect, { currentEngine } from './StackEngineSelect';
import { normalizeBackend, DEFAULT_BACKEND, BACKENDS } from './coordinatorData';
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

test('BACKENDS ids are exactly what the proxy dispatches on', () => {
  // proxy_configure_spawn.cpp branches on these literals. 'llamacpp' here meant
  // spawn fell through to llama while every `backend == "llama"` test missed.
  expect(BACKENDS.map((b) => b.id).sort()).toEqual(['llama', 'mlx', 'vllm']);
});

test('legacy llamacpp spellings normalise to llama', () => {
  expect(normalizeBackend('llamacpp')).toBe('llama');
  expect(normalizeBackend('llama.cpp')).toBe('llama');
  expect(normalizeBackend('llama_cpp')).toBe('llama');
});

test('known ids pass through untouched', () => {
  ['llama', 'vllm', 'mlx', 'docker-vllm'].forEach((id) => {
    expect(normalizeBackend(id)).toBe(id);
  });
});

test('default backend is llama — mlx is Apple-only and cannot start on Linux', () => {
  expect(DEFAULT_BACKEND).toBe('llama');
});

test('currentEngine reports the single engine when the roster agrees', () => {
  expect(currentEngine([{ backend: 'vllm' }, { backend: 'vllm' }])).toBe('vllm');
});

test('currentEngine normalises before comparing, so llamacpp+llama is not "mixed"', () => {
  expect(currentEngine([{ backend: 'llamacpp' }, { backend: 'llama' }])).toBe('llama');
});

test('currentEngine reports mixed rather than silently picking one', () => {
  expect(currentEngine([{ backend: 'llama' }, { backend: 'vllm' }])).toBe('mixed');
});

test('currentEngine falls back to the default for unset/empty rosters', () => {
  expect(currentEngine([])).toBe(DEFAULT_BACKEND);
  expect(currentEngine([{ name: 'a' }])).toBe(DEFAULT_BACKEND);
});

test('Linux stack engine picker omits MLX and does not rewrite an mlx roster', () => {
  mockHostNavigator(LINUX);
  const agents = [{ backend: 'mlx' }, { backend: 'mlx' }];
  expect(currentEngine(agents)).toBe('mlx');
  render(<StackEngineSelect agents={agents} onSelect={() => {}} />);
  expect(screen.queryByRole('button', { name: 'MLX' })).toBeNull();
  expect(screen.getByRole('button', { name: /llama\.cpp/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'vLLM' })).toBeTruthy();
  // Honesty path: mixed note rather than pretending the stack is llama/vLLM.
  expect(screen.getByText(/Mixed across/)).toBeTruthy();
});

test('Darwin stack engine picker still offers MLX', () => {
  mockHostNavigator(DARWIN);
  render(<StackEngineSelect agents={[{ backend: 'llama' }]} onSelect={() => {}} />);
  expect(screen.getByRole('button', { name: 'MLX' })).toBeTruthy();
});
