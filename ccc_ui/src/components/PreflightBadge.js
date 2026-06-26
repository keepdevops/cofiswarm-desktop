import React from 'react';

const BASE_STYLE = {
  fontSize: '0.72rem',
  alignSelf: 'center',
  padding: '0.1rem 0.45rem',
  borderRadius: '4px',
  whiteSpace: 'nowrap',
};

/** Find the first agent estimate matching a predicate, with its name. */
function firstAgent(estimates, predicate) {
  for (const [name, est] of Object.entries(estimates || {})) {
    if (predicate(est)) return { name, ...est };
  }
  return null;
}

/**
 * Derive the badge's visual state from a /api/simulate result.
 * Severity order: error > context overflow > budget overrun > truncation > ok.
 */
function deriveState({ preflight, checking, error }) {
  if (error) {
    return { tone: 'var(--color-warn, #f59e0b)', text: 'scan unavailable',
             title: 'Pre-flight scan failed — sending is still allowed.' };
  }
  if (checking || !preflight) {
    return { tone: 'var(--color-text-secondary, #9ca3af)',
             text: checking ? 'scanning…' : '', title: 'Estimating token cost…' };
  }
  const { estimated_tokens: total, agent_estimates: est } = preflight;
  const over = firstAgent(est, (e) => e.prompt_overflow);
  if (over) {
    return {
      tone: 'var(--color-danger, #ef4444)',
      text: `${over.name} prompt ${over.prompt_tokens} > ${over.context_window}-tok slot — will overflow`,
      title: 'The prompt exceeds this agent\'s context slot; the request will be rejected. Shorten the prompt or raise the agent context.',
    };
  }
  if (preflight.would_overrun) {
    return { tone: 'var(--color-warn, #f59e0b)', text: `≈${total} tok · over budget`,
             title: 'Estimated cost exceeds the mode token budget.' };
  }
  const trunc = firstAgent(est, (e) => e.gen_truncated);
  if (trunc) {
    return {
      tone: 'var(--color-warn, #f59e0b)',
      text: `≈${total} tok · ${trunc.name} output may truncate`,
      title: 'The prompt fits, but generation may be cut short by the context slot.',
    };
  }
  return { tone: 'var(--color-success, #22c55e)', text: `≈${total} tok · fits`,
           title: 'Estimated to fit every selected agent\'s context.' };
}

/** Pre-flight scan badge shown beside the Send/BROADCAST button. */
function PreflightBadge({ preflight, checking, error }) {
  const { tone, text, title } = deriveState({ preflight, checking, error });
  if (!text) return null;
  return (
    <span
      role="status"
      aria-live="polite"
      title={title}
      style={{ ...BASE_STYLE, color: tone, border: `1px solid ${tone}` }}
    >
      {text}
    </span>
  );
}

export default React.memo(PreflightBadge);
