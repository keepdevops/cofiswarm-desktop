import { useCallback, useEffect } from 'react';
import { saveEdit, unsavedText } from './replyEditSaves';
import { linkRuns } from './replyRunLink';
import { entryToReply } from './workspaceSession';

/**
 * Keeps in-editor edits of coordinator replies. A reply is saved by its run id:
 * rebuilt replies already carry one, and a reply from the current run (committed
 * with its `livePrompt`) takes it once history has its run (replyRunLink.js). An edit
 * not confirmed saved is kept by replyEditSaves.js; a confirmed one is in history.
 */
export function useReplyEdits({ messagesRef, setMessages, history }) {
  useEffect(() => {
    if (history?.length) setMessages((list) => linkRuns(list, history));
  }, [history, setMessages]);

  // Stable so CoordinatorBody's React.memo isn't defeated by a fresh callback.
  // The edit stands locally whatever its save answers (replyEditSaves.js).
  const editMessage = useCallback((id, newText) => {
    const target = messagesRef.current.find((msg) => msg.id === id);
    setMessages((list) => list.map((msg) => (msg.id === id ? { ...msg, text: newText } : msg)));
    if (!target?.runId) {
      console.warn(`Workspace: reply ${id} has no run id yet, so this edit stays local.`);
      return;
    }
    saveEdit(target.runId, newText);
  }, [messagesRef, setMessages]);

  const replyFor = useCallback(
    (entry) => unsavedText(entry._run_id) ?? entryToReply(entry),
    [],
  );

  return { editMessage, replyFor };
}
