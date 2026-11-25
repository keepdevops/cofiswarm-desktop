import { useCallback, useEffect, useRef } from 'react';
import { updateOrchestrateHistory } from '../../api/client';
import { linkRuns } from './replyRunLink';
import { entryToReply } from './workspaceSession';

/**
 * Keeps in-editor edits of coordinator replies. A reply is saved by its run id:
 * rebuilt replies already carry one, and a reply from the current run (committed
 * with its `livePrompt`) takes it once history has its run (replyRunLink.js). Edits
 * are also kept here, because the `history` prop is not refetched per keystroke and
 * rebuilding from it alone would undo them.
 */
export function useReplyEdits({ messagesRef, setMessages, history }) {
  const editsRef = useRef(new Map());

  useEffect(() => {
    if (history?.length) setMessages((list) => linkRuns(list, history));
  }, [history, setMessages]);

  // Stable so CoordinatorBody's React.memo isn't defeated by a fresh callback.
  // Saving is fire-and-forget; failures are logged in updateOrchestrateHistory.
  const editMessage = useCallback((id, newText) => {
    const target = messagesRef.current.find((msg) => msg.id === id);
    setMessages((list) => list.map((msg) => (msg.id === id ? { ...msg, text: newText } : msg)));
    if (!target?.runId) {
      console.warn(`Workspace: reply ${id} has no run id yet, so this edit stays local.`);
      return;
    }
    editsRef.current.set(target.runId, newText);
    updateOrchestrateHistory({ runId: target.runId, result: newText });
  }, [messagesRef, setMessages]);

  const replyFor = useCallback(
    (entry) => editsRef.current.get(entry._run_id) ?? entryToReply(entry),
    [],
  );

  return { editMessage, replyFor };
}
