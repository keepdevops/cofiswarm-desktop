import { send } from './httpClient';
// Routes: /api/architect/stream — callbacks: onToken, onAgentDone, onMetrics
// SSE dispatch: eventName === 'token', eventName === 'metrics' — impl in streamApi.stream.js
export { submitPromptStream } from './streamApi.stream';

/** Clear one session, or every session when sessionId is omitted. */
export async function clearSession(sessionId) {
  const body = sessionId ? { session_id: sessionId } : {};
  const res = await send('/session/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.error('[session] clear failed:', res.status);
    throw new Error(`session clear failed (${res.status})`);
  }
  return res.json();
}
