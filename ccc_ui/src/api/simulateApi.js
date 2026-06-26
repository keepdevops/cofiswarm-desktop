import { API_BASE } from './base';

/**
 * Dry-run a prompt against the active mode/agents without dispatching.
 * Returns the coordinator's cost + context-fit estimate:
 *   { mode, estimated_tokens, would_overrun, would_exceed_context,
 *     effective_max_select, agent_estimates: { name: { prompt_tokens,
 *     context_window, prompt_overflow, gen_truncated, expected_tokens } } }
 *
 * `signal` lets callers abort a stale request when the prompt changes.
 */
export async function simulatePrompt(prompt, { signal } = {}) {
  const res = await fetch(`${API_BASE}/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
    signal,
  });
  if (!res.ok) throw new Error(`simulatePrompt failed (${res.status})`);
  return res.json();
}
