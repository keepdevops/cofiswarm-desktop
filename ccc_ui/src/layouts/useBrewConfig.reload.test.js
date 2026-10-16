/**
 * useBrewConfig catalogue refresh.
 *
 * The model list used to be a mount-time snapshot: the loader effect was keyed on
 * `loadRetries` and nothing else ever bumped it, so invalidateModelsCache() (which
 * only clears a module-level cache) had no consumer to re-read it. A model added
 * or deleted on disk stayed invisible until a full page reload — and auto-tune
 * kept offering it as a downgrade target.
 */
import { act, renderHook } from '@testing-library/react';
import { fetchSwarmConfig, fetchModels, fetchAgents, invalidateModelsCache } from '../api/swarmApi';
import { useBrewConfig } from './useBrewConfig';

// Hoisted above the imports above by babel-plugin-jest-hoist, so the bindings
// resolve to these mocks.
jest.mock('../api/swarmApi', () => ({
  fetchSwarmConfig: jest.fn(),
  fetchModels: jest.fn(),
  fetchAgents: jest.fn(),
  invalidateModelsCache: jest.fn(),
}));

const A = { path: '/m/a.gguf', name: 'a', backend: 'llama', size_bytes: 1e9 };
const B = { path: '/m/b.gguf', name: 'b', backend: 'llama', size_bytes: 2e9 };

const CONFIG = { agents: [{ name: 'architect', model: '/m/a.gguf' }] };

const mount = () => renderHook(() => useBrewConfig({
  online: true, activeAgents: [], hostMemory: null, activeMode: null,
}));

// Let the mount fetch settle before asserting on reloads.
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  jest.clearAllMocks();
  fetchSwarmConfig.mockResolvedValue(CONFIG);
  fetchAgents.mockResolvedValue([]);
  fetchModels.mockResolvedValue([A]);
});

test('reloadConfig invalidates the cache and re-fetches', async () => {
  const { result } = mount();
  await settle();
  expect(fetchModels).toHaveBeenCalledTimes(1);

  fetchModels.mockResolvedValue([A, B]);
  act(() => { expect(result.current.reloadConfig(true)).toBe(true); });
  await settle();

  expect(invalidateModelsCache).toHaveBeenCalled();
  expect(fetchModels).toHaveBeenCalledTimes(2);
  expect(result.current.models.map((m) => m.path)).toEqual(['/m/a.gguf', '/m/b.gguf']);
});

test('an unchanged catalogue keeps the SAME array reference', async () => {
  // That reference is a dep of the auto-tune memo and of the sticky plan's
  // signature — a fresh array every refresh would drop an applied tune table for
  // no reason.
  const { result } = mount();
  await settle();
  const first = result.current.models;

  fetchModels.mockResolvedValue([{ ...A }]); // same content, new objects
  act(() => { result.current.reloadConfig(true); });
  await settle();

  expect(result.current.models).toBe(first);
});

test('an ambient reload inside the throttle window is skipped and logged', async () => {
  const debug = jest.spyOn(console, 'debug').mockImplementation(() => {});
  const { result } = mount();
  await settle();

  let accepted;
  act(() => { accepted = result.current.reloadConfig(); });
  expect(accepted).toBe(false);
  expect(debug).toHaveBeenCalledWith(expect.stringContaining('reload skipped'));
  expect(fetchModels).toHaveBeenCalledTimes(1);
  debug.mockRestore();
});

test('force bypasses the throttle — the ↻ Refresh Models button', async () => {
  const { result } = mount();
  await settle();
  act(() => { expect(result.current.reloadConfig(true)).toBe(true); });
  await settle();
  expect(fetchModels).toHaveBeenCalledTimes(2);
});

test('a window focus event refreshes once the throttle window has passed', async () => {
  const realNow = Date.now;
  const { result } = mount();
  await settle();
  expect(result.current.models).toBeTruthy();
  expect(fetchModels).toHaveBeenCalledTimes(1);

  // Jump past RELOAD_MIN_MS rather than waiting on real timers.
  Date.now = () => realNow() + 60000;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
  });
  await settle();
  Date.now = realNow;

  expect(fetchModels).toHaveBeenCalledTimes(2);
});

test('a failing load retries three times, then surfaces the error', async () => {
  // 1 s + 2 s + 4 s of backoff: a warming proxy gets ~7 s, not ~23 s.
  jest.useFakeTimers();
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    fetchSwarmConfig.mockRejectedValue(new Error('proxy down'));
    const { result } = mount();
    await settle();
    for (const ms of [1000, 2000, 4000]) {
      expect(result.current.loadError).toBe('');
      await act(async () => { jest.advanceTimersByTime(ms); });
      await settle();
    }
    expect(fetchSwarmConfig).toHaveBeenCalledTimes(4);
    expect(result.current.loadError).toBe('proxy down');
    expect(result.current.configLoaded).toBe(true);
  } finally {
    spy.mockRestore();
    jest.useRealTimers();
  }
});

test('an unreachable proxy loads an empty roster — no retry, no load error', async () => {
  const err = new Error('Failed to fetch swarm config: proxy unreachable');
  err.code = 'PROXY_UNREACHABLE';
  fetchSwarmConfig.mockRejectedValue(err);
  const { result } = mount();
  await settle();

  expect(result.current.configLoaded).toBe(true);
  expect(result.current.roles).toEqual([]);
  expect(result.current.loadError).toBe('');
  expect(fetchSwarmConfig).toHaveBeenCalledTimes(1);
});

test('a proxy that answers with an error still takes the retry path', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  fetchSwarmConfig.mockRejectedValue(new Error('Failed to fetch swarm config: HTTP 500'));
  const { result } = mount();
  await settle();

  expect(result.current.configLoaded).toBe(false);
});
