import { useCallback, useEffect, useRef } from 'react';

// Same transcript apart from votes: nothing to read was added.
const sameButVotes = (a, b) => a.length === b.length && a.every((msg, i) => (
  msg === b[i] || (msg.id === b[i].id && msg.text === b[i].text && msg.runId === b[i].runId)));

/**
 * Keeps the transcript scrolled to its end while the user is there. `stickRef` is
 * false once the user scrolls up, so streamed text doesn't yank them back down. A
 * ref, so scroll ticks don't re-render. `pin()` scrolls to the end on the next
 * transcript change, even to one that reads the same. `bodyRef` is a callback ref:
 * the transcript moves to a new element when it floats or docks, and a new one
 * opens at its end while the user was there, else where they had scrolled to.
 */
export function useStickToBottom(messages, liveText, awaiting) {
  const bodyRef = useRef(null);
  const stickRef = useRef(true);
  const lastRef = useRef(null);
  const topRef = useRef(0); // the user's scroll position, for a new element

  const setBody = useCallback((el) => {
    bodyRef.current = el;
    if (el) el.scrollTop = stickRef.current ? el.scrollHeight : topRef.current;
  }, []);

  const onBodyScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    topRef.current = el.scrollTop;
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

  return { bodyRef: setBody, pin, onBodyScroll };
}
