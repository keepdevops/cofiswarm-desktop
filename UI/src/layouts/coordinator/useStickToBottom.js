import { useCallback, useEffect, useRef } from 'react';

// Same transcript apart from votes: nothing to read was added.
const sameButVotes = (a, b) => a.length === b.length && a.every((msg, i) => (
  msg === b[i] || (msg.id === b[i].id && msg.text === b[i].text && msg.runId === b[i].runId)));

/**
 * Keeps the transcript scrolled to its end while the user is there. `stickRef` is
 * false once the user scrolls up, so streamed text doesn't yank them back down. A
 * ref, so scroll ticks don't re-render. `pin()` scrolls to the end on the next
 * transcript change, even to one that reads the same.
 */
export function useStickToBottom(messages, liveText, awaiting) {
  const bodyRef = useRef(null);
  const stickRef = useRef(true);
  const lastRef = useRef(null);

  const onBodyScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    const last = lastRef.current;
    lastRef.current = { messages, liveText, awaiting };
    if (last && last.liveText === liveText && last.awaiting === awaiting
      && sameButVotes(last.messages, messages)) return;
    if (stickRef.current && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [messages, liveText, awaiting]);

  const pin = useCallback(() => {
    stickRef.current = true;
    lastRef.current = null;
  }, []);

  return { bodyRef, pin, onBodyScroll };
}
