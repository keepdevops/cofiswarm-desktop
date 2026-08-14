import { render, screen } from '@testing-library/react';
import StackEngineSelect, { currentEngine } from './StackEngineSelect';
import { normalizeBackend, DEFAULT_BACKEND, BACKENDS } from './coordinatorData';

test('BACKENDS ids are the engines the UI offers (llama + vLLM; no MLX)', () => {
  // proxy_configure_spawn.cpp also knows 'mlx', but the wizard no longer offers
  // it — Apple Silicon only, and the Linux/CUDA stack has no MLX path to start.
  expect(BACKENDS.map((b) => b.id).sort()).toEqual(['llama', 'vllm']);
  expect(BACKENDS.map((b) => b.id)).not.toContain('mlx');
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

test('stack engine picker offers llama.cpp and vLLM, not MLX', () => {
  render(<StackEngineSelect agents={[{ backend: 'llama' }]} onSelect={() => {}} />);
  expect(screen.getByRole('button', { name: /llama/i })).toBeTruthy();
  expect(screen.getByRole('button', { name: /vLLM/i })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^MLX$/i })).toBeNull();
});
