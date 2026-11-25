import { useCallback, useRef } from 'react';

/** The entry with its verdict replaced; null removes it. */
function withOutcome(entry, verdict) {
  const { _outcome: _replaced, ...rest } = entry;
  return verdict === null ? rest : { ...rest, _outcome: { verdict, source: 'user', note: null } };
}

const withFinal = (entry, text) => ({ ...entry, _final: text });

/** History with one run's entry changed. */
const changeRun = (entries, { runId, change, value }) => entries.map(
  (entry) => (entry?._run_id === runId ? change(entry, value) : entry),
);

/**
 * Saved votes and saved reply edits, in the in-memory history. A history load that
 * began before one was confirmed may not contain it, so `merge` puts back those
 * confirmed since the load's `mark()`. A load that began later is taken as it is, and
 * an edit it already contains is forgotten. `merge` answers null for a load that began
 * before one already taken: what it missed is in that one.
 */
export function useHistoryOutcomes(setHistory) {
  const countRef = useRef(0);
  const takenRef = useRef(0); // the newest mark taken
  const votesRef = useRef(new Map()); // run id -> { runId, change, value, at: count }
  const editsRef = useRef(new Map()); // the same

  const note = useCallback((kept, runId, change, value) => {
    countRef.current += 1;
    const saved = { runId, change, value, at: countRef.current };
    kept.set(runId, saved);
    setHistory((entries) => changeRun(entries, saved));
  }, [setHistory]);

  const noteOutcome = useCallback((runId, verdict) => note(votesRef.current, runId, withOutcome, verdict), [note]);
  const noteEdit = useCallback((runId, text) => note(editsRef.current, runId, withFinal, text), [note]);

  const mark = useCallback(() => countRef.current, []);

  const merge = useCallback((entries, since) => {
    if (since < takenRef.current) return null;
    takenRef.current = since;
    const edits = editsRef.current;
    edits.forEach(({ at }, runId) => { if (at <= since) edits.delete(runId); });
    return [...votesRef.current.values(), ...edits.values()]
      .filter(({ at }) => at > since)
      .reduce(changeRun, entries);
  }, []);

  return { noteOutcome, noteEdit, mark, merge };
}
