/**
 * Agent responses are supposed to be plain prose, but models sometimes
 * "freelance" structured output — wrapping the real answer in a JSON object
 * (e.g. `{"final": "...", "reasoning": "..."}`) or a ```json fenced block.
 * That raw blob then leaks into the agent card instead of the actual result.
 *
 * `unwrapAgentText` detects that shape and returns the human-readable field so
 * the UI shows clean per-agent results. It is deliberately conservative: if the
 * text is not an obvious single-object JSON wrapper, the original string is
 * returned untouched (so normal prose, markdown, and code blocks are never
 * mangled). Failures are logged, never thrown — display must not break.
 */

// Priority order of fields that hold the actual answer. First string match wins.
const ANSWER_FIELDS = [
  'response', 'final', 'answer', 'output',
  'content', 'result', 'text', 'message', 'completion',
];

// Strip a single surrounding ```json … ``` (or bare ``` … ```) fence, if present.
function stripJsonFence(s) {
  const fence = s.match(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i);
  return fence ? fence[1].trim() : s;
}

export function unwrapAgentText(text) {
  if (typeof text !== 'string') return text;
  const trimmed = stripJsonFence(text.trim());
  // Only attempt a parse when it actually looks like a lone JSON object.
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return text;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Partial/streaming or malformed JSON — show the raw text as-is.
    return text;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return text;

  for (const field of ANSWER_FIELDS) {
    const val = parsed[field];
    if (typeof val === 'string' && val.trim()) {
      return val;
    }
  }
  // A JSON object with no recognized answer field — leave it visible rather
  // than hiding content the user may need.
  return text;
}

export default unwrapAgentText;
