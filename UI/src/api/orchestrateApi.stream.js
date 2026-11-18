import { API_BASE } from './base';
import { buildStreamBody, eventJson, fetchSseStream, readSseStream } from './sseStreamReader';

/** Split text into n roughly equal word-boundary chunks. */
export function splitIntoChunks(text, n) {
  const words = text.trim().split(/\s+/);
  if (words.length === 0 || n < 1) return [text];
  const size = Math.ceil(words.length / n);
  const chunks = [];
  for (let i = 0; i < words.length; i += size) {
    const chunk = words.slice(i, i + size).join(' ');
    if (chunk) chunks.push(chunk);
  }
  return chunks;
}

/**
 * POST /api/orchestrate/stream — SSE streaming for Python orchestration modes.
 * callbacks: { onToken(agentId, text), onAgentDone(agentId), onDone(meta), onError(agentId, msg) }
 * Returns a cancel function.
 */
export function submitOrchestrateStream(mode, prompt, params = {}, opts = {}, callbacks = {}) {
  const { onToken, onAgentStart, onAgentDone, onDone, onError } = callbacks;
  const controller = new AbortController();
  const body = buildStreamBody(prompt, undefined, opts, { mode, params });

  (async () => {
    try {
      const streamBody = await fetchSseStream(
        `${API_BASE}/orchestrate/stream`, body, controller.signal, '[orchestrate/stream]');
      await readSseStream(streamBody, {
        logPrefix: '[orchestrate/stream]',
        onDone: (dataStr) => {
          if (dataStr == null || dataStr === '' || dataStr === '[DONE]') { onDone?.({}); return; }
          const data = eventJson('done', dataStr, '[orchestrate/stream]');
          onDone?.(data && typeof data === 'object' ? data : {});
        },
        onReadError: (err) => onError?.(null, err.message),
        dispatchEvent: (eventName, dataStr) => {
          const data = eventJson(eventName, dataStr, '[orchestrate/stream]');
          if (data === null) {
            if (eventName === 'error') onError?.(null, String(dataStr));  // a plain-text failure
            return;
          }
          if (eventName === 'token') onToken?.(data.agent_id, data.text);
          else if (eventName === 'agent_start') onAgentStart?.(data.agent_id, data.meta);
          else if (eventName === 'agent_end') onAgentDone?.(data.agent_id);
          else if (eventName === 'error') {
            console.error('[orchestrate/stream] error:', data);
            onError?.(data.agent_id ?? null, data.error ?? String(data));
          }
        },
      });
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('[orchestrate/stream] fetch failed:', err);
        onError?.(null, err.message);
      }
    }
  })();

  return () => controller.abort();
}
