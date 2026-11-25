import { useCallback, useRef } from 'react';

/** History with one run's verdict replaced; null removes it. */
function withOutcome(entries, runId, verdict) {
  return entries.map((entry) => {
    if (entry?._run_id !== runId) return entry;
    const { _outcome: _replaced, ...rest } = entry;
    return verdict === null ? rest : { ...rest, _outcome: { verdict, source: 'user', note: null } };
  });
}

/**
 * Saved votes, in the in-memory history. A history load that began before a vote
 * was confirmed may not contain it, so `merge` puts back the votes confirmed since
 * the load's `mark()`. A load that began later is taken as it is.
 */
export function useHistoryOutcomes(setHistory) {
  const countRef = useRef(0);
  const votesRef = useRef(new Map()); // run id -> { verdict, at: count }

  const noteOutcome = useCallback((runId, verdict) => {
    countRef.current += 1;
    votesRef.current.set(runId, { verdict, at: countRef.current });
    setHistory((entries) => withOutcome(entries, runId, verdict));
  }, [setHistory]);

  const mark = useCallback(() => countRef.current, []);

  const merge = useCallback((entries, since) => {
    let merged = entries;
    votesRef.current.forEach(({ verdict, at }, runId) => {
      if (at > since) merged = withOutcome(merged, runId, verdict);
    });
    return merged;
  }, []);

  return { noteOutcome, mark, merge };
}
