import { API_BASE } from './base';
import { buildStreamBody, fetchSseStream, readSseStream } from './sseStreamReader';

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

  const parseEvent = (dataStr) => {
    try { return JSON.parse(dataStr); } catch { return dataStr; }
  };

  (async () => {
    try {
      const streamBody = await fetchSseStream(
        `${API_BASE}/api/orchestrate/stream`, body, controller.signal, '[orchestrate/stream]');
      await readSseStream(streamBody, {
        logPrefix: '[orchestrate/stream]',
        onDone: (dataStr) => {
          if (dataStr == null || dataStr === '') { onDone?.({}); return; }
          const data = parseEvent(dataStr);
          onDone?.(data && typeof data === 'object' ? data : {});
        },
        onReadError: (err) => onError?.(null, err.message),
        dispatchEvent: (eventName, dataStr) => {
          const data = parseEvent(dataStr);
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
