import { MLX_API_BASE } from './base';
import { send } from './httpClient';
// Routes: /api/architect/stream — callbacks: onToken, onAgentDone, onMetrics
// SSE dispatch: eventName === 'token', eventName === 'metrics' — impl in streamApi.stream.js
export { submitPromptStream, submitPromptStreamMlx } from './streamApi.stream';

/** Clear an MLX session cache. Pass sessionId to clear one, omit to clear all. */
export async function clearMlxSession(sessionId) {
  const body = sessionId ? { session_id: sessionId } : {};
  const res = await send('/session/clear', {
    base: MLX_API_BASE,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`mlx session clear failed (${res.status})`);
  return res.json();
}
