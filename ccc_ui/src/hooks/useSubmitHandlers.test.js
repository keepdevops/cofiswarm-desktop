/**
 * useSubmitHandlers tests.
 *
 * Covers:
 * - handleSubmit: basic submission, context policy injection for sessions
 * - handleSubmit: pipeline/cascade modes include 'final' in context
 * - handleSubmit: errors are caught and logged without throwing
 * - Stress: 50 random mode × session × opt combinations
 */
import { renderHook, act } from '@testing-library/react';
import { useSubmitHandlers } from './useSubmitHandlers';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeHook(overrides = {}) {
  const submit = jest.fn().mockResolvedValue(undefined);
  const loadHistory = jest.fn().mockResolvedValue([]);
  const opts = {
    submit,
    loadHistory,
    currentSession: null,
    activeMode: 'flat',
    useRag: false,
    activeAgents: [],
    ...overrides,
  };
  return { submit, loadHistory, opts };
}

// ---------------------------------------------------------------------------
// handleSubmit — basic
// ---------------------------------------------------------------------------

test('handleSubmit calls submit with prompt and temperature', async () => {
  const { submit, opts } = makeHook();
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => {
    await result.current.handleSubmit('hello', 0.3);
  });
  expect(submit).toHaveBeenCalledWith('hello', 0.3, expect.objectContaining({ useRag: false }));
});

test('handleSubmit does not throw on submit error', async () => {
  const submit = jest.fn().mockRejectedValue(new Error('network down'));
  const { opts } = makeHook({ submit });
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => {
    await expect(result.current.handleSubmit('p', 0.2)).resolves.toBeUndefined();
  });
  expect(spy).toHaveBeenCalled();
  spy.mockRestore();
});

// ---------------------------------------------------------------------------
// handleSubmit — session context policy injection
// ---------------------------------------------------------------------------

test('handleSubmit injects followup + contextPolicy for existing session (flat mode)', async () => {
  const { submit, opts } = makeHook({
    currentSession: { sessionId: 'abc', runId: 'r1' },
    activeMode: 'flat',
  });
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => { await result.current.handleSubmit('q', 0.2); });
  const callOpts = submit.mock.calls[0][2];
  expect(callOpts.followup).toBe(true);
  expect(callOpts.contextPolicy.include).toContain('original_prompt');
  expect(callOpts.contextPolicy.include).not.toContain('final');
});

test('handleSubmit includes final in contextPolicy for pipeline mode', async () => {
  const { submit, opts } = makeHook({
    currentSession: { sessionId: 'abc', runId: 'r1' },
    activeMode: 'pipeline',
  });
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => { await result.current.handleSubmit('q', 0.2); });
  const callOpts = submit.mock.calls[0][2];
  expect(callOpts.contextPolicy.include).toContain('final');
});

test('handleSubmit includes final in contextPolicy for cascade mode', async () => {
  const { submit, opts } = makeHook({
    currentSession: { sessionId: 'abc', runId: 'r1' },
    activeMode: 'cascade',
  });
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => { await result.current.handleSubmit('q', 0.2); });
  const callOpts = submit.mock.calls[0][2];
  expect(callOpts.contextPolicy.include).toContain('final');
});

test('handleSubmit does NOT inject followup when no currentSession', async () => {
  const { submit, opts } = makeHook({ currentSession: null });
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => { await result.current.handleSubmit('q', 0.2); });
  const callOpts = submit.mock.calls[0][2];
  expect(callOpts.followup).toBeUndefined();
});

test('handleSubmit forwards useRag and rag opts from PromptInput merge', async () => {
  const { submit, opts } = makeHook({ useRag: true });
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => {
    await result.current.handleSubmit('write fib in python', 0.2, { ragTopK: 5 });
  });
  expect(submit).toHaveBeenCalledWith(
    'write fib in python',
    0.2,
    expect.objectContaining({ useRag: true, ragTopK: 5 }),
  );
});

// ---------------------------------------------------------------------------
// Empty / whitespace prompts
// ---------------------------------------------------------------------------

test('handleSubmit passes empty string prompt through to submit', async () => {
  const { submit, opts } = makeHook();
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => { await result.current.handleSubmit('', 0.3); });
  expect(submit).toHaveBeenCalledWith('', 0.3, expect.any(Object));
});

test('handleSubmit passes whitespace-only prompt through to submit', async () => {
  const { submit, opts } = makeHook();
  const { result } = renderHook(() => useSubmitHandlers(opts));
  await act(async () => { await result.current.handleSubmit('   ', 0.3); });
  expect(submit).toHaveBeenCalledWith('   ', 0.3, expect.any(Object));
});

// ---------------------------------------------------------------------------
// Special characters in prompts
// ---------------------------------------------------------------------------

const SPECIAL_PROMPTS = [
  'Hello\nworld',                          // newlines
  'Tab\there',                             // tabs
  '<script>alert("xss")</script>',         // HTML/XSS
  "It's a \"test\" with 'quotes'",         // mixed quotes
  '{"key": "value", "n": 42}',            // JSON-like
  'prompt; rm -rf /',                      // shell injection attempt
  '日本語テスト',                            // unicode / CJK
  '🔥 emoji prompt 🚀',                   // emoji
  'a'.repeat(5000),                        // very long prompt
  '\x00\x01\x1f',                          // control characters
];

test.each(SPECIAL_PROMPTS)(
  'handleSubmit passes special prompt through without throwing: %s',
  async (prompt) => {
    const { submit, opts } = makeHook();
    const { result } = renderHook(() => useSubmitHandlers(opts));
    await act(async () => { await result.current.handleSubmit(prompt, 0.3); });
    expect(submit).toHaveBeenCalledWith(prompt, 0.3, expect.any(Object));
  }
);

// ---------------------------------------------------------------------------
// Stress: 50 random mode × session combinations
// ---------------------------------------------------------------------------

const MODES = ['flat', 'pipeline', 'cascade', 'router'];

test('stress: 50 random mode×session combos never throw', async () => {
  for (let i = 0; i < 50; i++) {
    const activeMode = MODES[i % MODES.length];
    const hasSession = i % 2 === 0;
    const { submit, loadHistory, opts } = makeHook({
      activeMode,
      currentSession: hasSession ? { sessionId: `s${i}`, runId: `r${i}` } : null,
    });
    const { result } = renderHook(() => useSubmitHandlers(opts));
    await act(async () => {
      await result.current.handleSubmit(`prompt-${i}`, 0.2 + (i % 5) * 0.1);
    });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(loadHistory).toHaveBeenCalledTimes(1);
  }
});
