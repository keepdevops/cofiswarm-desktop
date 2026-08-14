import { currentEngine } from './StackEngineSelect';
import { normalizeBackend, DEFAULT_BACKEND, BACKENDS } from './coordinatorData';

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
