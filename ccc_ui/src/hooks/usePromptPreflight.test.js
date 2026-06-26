/**
 * Pre-flight hook: debounces, POSTs the prompt to /api/simulate, and exposes
 * the parsed estimate. Also proves the simulateApi → base module chain resolves
 * and that short prompts skip the round-trip.
 */
import '@testing-library/jest-dom';
import { renderHook, waitFor, act } from '@testing-library/react';
import { usePromptPreflight } from './usePromptPreflight';

beforeEach(() => {
  jest.useFakeTimers();
  global.fetch = jest.fn(() => Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({ estimated_tokens: 42, would_exceed_context: false,
                         agent_estimates: {} }),
  }));
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  jest.resetAllMocks();
});

test('skips the round-trip for prompts below the minimum length', () => {
  renderHook(() => usePromptPreflight('hi'));
  act(() => { jest.advanceTimersByTime(1000); });
  expect(global.fetch).not.toHaveBeenCalled();
});

test('debounces then returns the parsed simulate estimate', async () => {
  const { result } = renderHook(() => usePromptPreflight('design an auth service'));
  act(() => { jest.advanceTimersByTime(500); });
  await waitFor(() => expect(result.current.preflight).not.toBeNull());
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(global.fetch.mock.calls[0][0]).toMatch(/\/simulate$/);
  expect(result.current.preflight.estimated_tokens).toBe(42);
});

test('does not scan while disabled (run in flight)', () => {
  renderHook(() => usePromptPreflight('design an auth service', { enabled: false }));
  act(() => { jest.advanceTimersByTime(1000); });
  expect(global.fetch).not.toHaveBeenCalled();
});

test('aborts an in-flight scan when disabled mid-run — no stale repopulate', async () => {
  // A request whose resolution we control, so we can model a server response
  // that arrives AFTER the run starts. It rejects with AbortError if aborted.
  let deliverLateResponse;
  global.fetch = jest.fn((url, { signal }) => new Promise((resolve, reject) => {
    deliverLateResponse = () => resolve({
      ok: true, status: 200,
      json: async () => ({ estimated_tokens: 99, agent_estimates: {} }),
    });
    signal.addEventListener('abort', () => {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  }));

  const { result, rerender } = renderHook(
    ({ enabled }) => usePromptPreflight('design an auth service', { enabled }),
    { initialProps: { enabled: true } },
  );
  // Debounce fires → request dispatched and in flight (not yet resolved).
  act(() => { jest.advanceTimersByTime(500); });
  expect(global.fetch).toHaveBeenCalledTimes(1);

  // A run starts (enabled → false): this must abort the in-flight request.
  await act(async () => { rerender({ enabled: false }); });
  // The server response lands late — without the abort it would repopulate
  // `preflight` and re-show the badge during the run.
  await act(async () => { deliverLateResponse(); });

  expect(result.current.preflight).toBeNull();
  expect(result.current.checking).toBe(false);
});
