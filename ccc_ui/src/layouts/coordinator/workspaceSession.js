import { useEffect, useRef } from 'react';

const META_KEYS = new Set(['prompt', 'temperature', 'timestamp', '_final', '_mode', '_session_id', '_run_id']);

const shortTokens = (n) => (n < 1024 ? String(n) : `${Math.round(n / 1024)}k`);

/** The roster's context window as `8k` or `2k–32k`; null when no agent has one. */
export function contextLabel(agents) {
  const sizes = (agents || []).map((a) => Number(a.context)).filter((n) => n > 0);
  if (!sizes.length) return null;
  const lo = Math.min(...sizes);
  const hi = Math.max(...sizes);
  return lo === hi ? shortTokens(lo) : `${shortTokens(lo)}–${shortTokens(hi)}`;
}

export const NO_OUTPUT_TEXT = '⚠ The run finished without any output. Try again, or pick different agents for this mode.';

export function greeting(session, patternName, count) {
  return {
    id: `greet-${session}`,
    from: 'coordinator',
    text: `Hello! I'm running the ${patternName} architecture. ${count} specialized agents are ready.`,
  };
}

/** One agent is plain text. Several are labelled blocks. History metadata is skipped. */
/** The end of a session id: ids start with a shared prefix and timestamp. */
export function shortSessionId(id) {
  return id ? String(id).slice(-8) : '';
}

export function joinAgentReplies(record) {
  const names = Object.keys(record || {}).filter((k) => !META_KEYS.has(k) && record[k]);
  if (names.length === 0) return '';
  if (names.length === 1) return record[names[0]];
  return names.map((n) => `**${n}**\n${record[n]}`).join('\n\n');
}

export function entryToReply(entry) {
  if (!entry) return '';
  if (entry._final) return entry._final;
  return joinAgentReplies(entry);
}

/**
 * After the first paint, reset the transcript once when the active mode becomes
 * the named graph just created. A later switch to some other graph does not
 * reset — that graph was not the one this session created.
 */
export function useCreatedGraphReset(createdGraph, activeMode, resetRef) {
  const skipMount = useRef(true);
  const seen = useRef(null);
  useEffect(() => {
    if (skipMount.current) {
      skipMount.current = false;
      return;
    }
    if (!createdGraph || activeMode !== createdGraph || seen.current === createdGraph) return;
    seen.current = createdGraph;
    resetRef.current();
  }, [createdGraph, activeMode, resetRef]);
}
