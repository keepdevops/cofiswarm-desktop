import { useCallback, useEffect } from 'react';
import { entryVerdict } from './workspaceSession';

/**
 * Keeps the votes in the transcript in step with history. A reply takes its run's
 * stored verdict whenever history changes (call after useReplyEdits, which gives a
 * live reply its run id). A saved vote goes to the message and, through
 * onRunOutcome, to the history entry, both by run id.
 */
export function useReplyOutcomes({ setMessages, history, onRunOutcome }) {
  useEffect(() => {
    if (!history?.length) return;
    const verdicts = new Map();
    history.forEach((entry) => { if (entry?._run_id) verdicts.set(entry._run_id, entryVerdict(entry)); });
    setMessages((list) => {
      const stale = (msg) => msg.runId && verdicts.has(msg.runId)
        && (msg.outcome ?? null) !== verdicts.get(msg.runId);
      if (!list.some(stale)) return list;
      return list.map((msg) => (stale(msg) ? { ...msg, outcome: verdicts.get(msg.runId) } : msg));
    });
  }, [history, setMessages]);

  return useCallback((runId, verdict) => {
    setMessages((list) => list.map((msg) => (msg.runId === runId ? { ...msg, outcome: verdict } : msg)));
    onRunOutcome?.(runId, verdict);
  }, [setMessages, onRunOutcome]);
}
