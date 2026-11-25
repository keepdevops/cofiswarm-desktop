import { useEffect, useRef } from 'react';

// Bookkeeping in a history entry: these three, and every "_" key (_final, _mode,
// _meta, _shown, _orchestrate, …). Same rule as run_entry_keys.h on the server.
const META_KEYS = new Set(['prompt', 'temperature', 'timestamp']);
const isMeta = (key) => key.startsWith('_') || META_KEYS.has(key);

const shortTokens = (n) => (n < 1024 ? String(n) : `${Math.round(n / 1024)}k`);

/** The roster's context window as `8k` or `2k–32k`; null when no agent has one. */
export function contextLabel(agents) {
  const sizes = (agents || []).map((a) => Number(a.context)).filter((n) => n > 0);
  if (!sizes.length) return null;
  const lo = Math.min(...sizes);
  const hi = Math.max(...sizes);
  return lo === hi ? shortTokens(lo) : `${shortTokens(lo)}–${shortTokens(hi)}`;
}

let lastMessage = 0;

/** An id no other message has, in any session: a message's editors are its own. */
export function messageId(prefix) {
  lastMessage += 1;
  return `${prefix}${lastMessage}`;
}

/** The id of a stored run's message: the same whenever that run is shown, and no other's. */
export const entryMessageId = (prefix, entry, index) => (
  `${prefix}${index}-${entry._run_id ?? `${entry._session_id}-${entry.timestamp}`}`);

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

// A saved run's `_shown` holds what an agent showed on screen where that is not
// its stored work: an engine refusal or a time-budget notice. Prefer it, so a
// reopened run shows what the user saw, failures included.
export function joinAgentReplies(record) {
  const shown = record && typeof record._shown === 'object' && record._shown ? record._shown : {};
  const text = (k) => (typeof shown[k] === 'string' ? shown[k] : record[k]);
  const keys = new Set([...Object.keys(record || {}), ...Object.keys(shown)]);
  const names = [...keys].filter((k) => !isMeta(k) && typeof text(k) === 'string' && text(k));
  if (names.length === 0) return '';
  if (names.length === 1) return text(names[0]);
  return names.map((n) => `**${n}**\n${text(n)}`).join('\n\n');
}

export const STOPPED_NOTE = 'Stopped. The reply above is incomplete.';
export const STOPPED_EMPTY_TEXT = 'Stopped before any agent replied.';

/** A stopped run's reply: what had arrived, marked incomplete. */
export const stoppedReply = (text) => (text ? `${text}\n\n${STOPPED_NOTE}` : STOPPED_EMPTY_TEXT);

const countNotes = (text) => text.split(`\n${STOPPED_NOTE}`).length - 1;

// An edit saves the reply as shown, note included, and the user may type after it. The
// agents' own words may hold the sentence too, so it counts only beyond what they wrote.
function hasStoppedNote(entry, text) {
  return text === entry._final && countNotes(`\n${text}`) > countNotes(`\n${joinAgentReplies(entry)}`);
}

export function entryToReply(entry) {
  if (!entry) return '';
  const text = entry._final || joinAgentReplies(entry);
  return entry._stopped && !hasStoppedNote(entry, text) ? stoppedReply(text) : text;
}

/** The stored vote on a run: 'up', 'down', or null. */
export function entryVerdict(entry) {
  const verdict = entry?._outcome?.verdict;
  return verdict === 'up' || verdict === 'down' ? verdict : null;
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
