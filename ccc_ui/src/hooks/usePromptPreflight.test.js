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
