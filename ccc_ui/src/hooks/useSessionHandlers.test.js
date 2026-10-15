/**
 * useSessionHandlers tests.
 *
 * Covers:
 * - handleSwitchSession: no-op when sessionId not found in history
 * - handleSwitchSession: finds last entry, updates session
 * - handleClearSession: resets all session state
 */
import { renderHook, act } from '@testing-library/react';
import { useSessionHandlers } from './useSessionHandlers';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSetters() {
  return {
    setResponses:     jest.fn(),
    setFinalAnswer:   jest.fn(),
    setLastMeta:      jest.fn(),
    setCurrentSession: jest.fn(),
  };
}

function makeOpts(historyOverride = [], setterOverrides = {}) {
  return {
    history: historyOverride,
    ...makeSetters(),
    ...setterOverrides,
  };
}

// ---------------------------------------------------------------------------
// handleSwitchSession
// ---------------------------------------------------------------------------

test('handleSwitchSession is no-op for unknown sessionId', () => {
  const history = [{ _session_id: 's1', _run_id: 'r1' }];
  const opts = makeOpts(history);
  const { result } = renderHook(() => useSessionHandlers(opts));
  act(() => { result.current.handleSwitchSession('s999'); });
  expect(opts.setCurrentSession).not.toHaveBeenCalled();
});

test('handleSwitchSession uses last matching entry', () => {
  const history = [
    { _session_id: 's1', _run_id: 'r1', _final: null },
    { _session_id: 's1', _run_id: 'r2', _final: 'answer' },
  ];
  const opts = makeOpts(history);
  const { result } = renderHook(() => useSessionHandlers(opts));
  act(() => { result.current.handleSwitchSession('s1'); });
  expect(opts.setCurrentSession).toHaveBeenCalledWith({ sessionId: 's1', runId: 'r2' });
  expect(opts.setFinalAnswer).toHaveBeenCalledWith('answer');
});

// ---------------------------------------------------------------------------
// handleClearSession
// ---------------------------------------------------------------------------

test('handleClearSession resets all session state', () => {
  const opts = makeOpts();
  const { result } = renderHook(() => useSessionHandlers(opts));
  act(() => { result.current.handleClearSession(); });
  expect(opts.setCurrentSession).toHaveBeenCalledWith(null);
  expect(opts.setResponses).toHaveBeenCalledWith({});
  expect(opts.setFinalAnswer).toHaveBeenCalledWith(null);
  expect(opts.setLastMeta).toHaveBeenCalledWith(null);
});
