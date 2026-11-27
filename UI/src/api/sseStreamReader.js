import { sendUrl } from './httpClient';
/** Shared SSE body builder and stream reader for architect + MLX endpoints. */

export function buildStreamBody(prompt, temperature, opts = {}, extra = {}) {
  const body = { prompt, temperature, ...extra };
  if (opts.sessionId) body.session_id = opts.sessionId;
  if (opts.parentRunId) body.parent_run_id = opts.parentRunId;
  if (opts.followup) body.followup = true;
  if (opts.qualityPass) body.quality_pass = true;
  if (opts.contextPolicy) body.context_policy = opts.contextPolicy;
  if (opts.useRag) body.use_rag = true;
  if (opts.useLessons) body.use_lessons = true;
  if (opts.ragTopK) body.rag_top_k = opts.ragTopK;
  if (typeof opts.ragMinScore === 'number' && Number.isFinite(opts.ragMinScore))
    body.rag_min_score = opts.ragMinScore;
  if (Array.isArray(opts.ragAgents) && opts.ragAgents.length > 0)
    body.rag_agents = opts.ragAgents;
  if (Array.isArray(opts.ragSources) && opts.ragSources.length > 0)
    body.rag_sources = opts.ragSources;
  if (typeof opts.kvPressure === 'number' && Number.isFinite(opts.kvPressure))
    body.kv_pressure = opts.kvPressure;
  if (opts.ragRerank) body.rag_rerank = true;
  // Per-session opt-out of RAG ingest. Server defaults to true, so only send
  // the flag when the user has explicitly disabled saving.
  if (opts.saveToRag === false) body.save_to_rag = false;
  return body;
}

/**
 * An event's JSON data, or null (logged) when it is not JSON or is null. A malformed event
 * used to be passed on as the raw string and vanish as onToken(undefined, …).
 */
export function eventJson(eventName, dataStr, logPrefix) {
  try {
    const data = JSON.parse(dataStr);
    if (data === null) console.error(`${logPrefix} "${eventName}" event is null, skipped`);
    return data;
  } catch (err) {
    console.error(`${logPrefix} "${eventName}" event is not JSON, skipped:`, String(dataStr).slice(0, 200), err);
    return null;
  }
}

export async function readSseStream(body, { dispatchEvent, onDone, onTes, onReadError, logPrefix = '[stream]' }) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let doneFired = false;
  const fireOnce = (dataStr) => { if (!doneFired) { doneFired = true; onDone?.(dataStr); } };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) { fireOnce(); break; }
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop();
      for (const block of blocks) {
        if (!block.trim()) continue;
        let eventName = 'message';
        let dataStr = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) eventName = line.slice(7).trim();
          else if (line.startsWith('data: ')) dataStr = line.slice(6);
        }
        if (eventName === 'done') { fireOnce(dataStr); continue; }
        // MS-72: extract meta.tes from session/metrics events and emit via onTes
        if (onTes && (eventName === 'session' || eventName === 'metrics')) {
          const d = eventJson(eventName, dataStr, logPrefix);
          if (typeof d?.meta?.tes === 'number') onTes(d.meta.tes);
          else if (typeof d?.tes === 'number') onTes(d.tes);
        }
        dispatchEvent(eventName, dataStr);
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      console.error(`${logPrefix} read error:`, err);
      onReadError?.(err);
    }
  }
}

export async function fetchSseStream(url, body, signal, logPrefix) {
  const res = await sendUrl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => `HTTP ${res.status}`);
    console.error(`${logPrefix} non-ok response:`, msg);
    throw new Error(msg);
  }
  if (!res.body) {
    console.error(`${logPrefix} response has no body`);
    throw new Error('stream response has no body');
  }
  return res.body;
}
