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
 * While they are at the end it stays there as replies finish laying out (code
 * editors draw after the text arrives), not only when the transcript changes.
 */
export function useStickToBottom(messages, liveText, awaiting) {
  const bodyRef = useRef(null);
  const stickRef = useRef(true);
  const lastRef = useRef(null);
  const topRef = useRef(0); // the user's scroll position, for a new element
  const growRef = useRef(null); // watches the transcript's rows grow

  const followGrowth = useCallback((el) => {
    growRef.current?.disconnect();
    growRef.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!stickRef.current || bodyRef.current !== el) return;
      el.scrollTop = el.scrollHeight;
      topRef.current = el.scrollTop;
    });
    ro.observe(el);
    Array.from(el.children).forEach((row) => ro.observe(row));
    growRef.current = ro;
  }, []);
  useEffect(() => () => growRef.current?.disconnect(), []);

  const setBody = useCallback((el) => {
    bodyRef.current = el;
    if (el) {
      el.scrollTop = stickRef.current ? el.scrollHeight : topRef.current;
      topRef.current = el.scrollTop;
    }
    followGrowth(el);
  }, [followGrowth]);

  const onBodyScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    // Only moving up leaves the end. A scroll event can arrive after the rows grew
    // under a scroll to the end; that is not the user leaving it.
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stickRef.current = true;
    else if (el.scrollTop < topRef.current) stickRef.current = false;
    topRef.current = el.scrollTop;
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (el && growRef.current) Array.from(el.children).forEach((row) => growRef.current.observe(row));
    const last = lastRef.current;
    lastRef.current = { messages, liveText, awaiting };
    if (last && last.liveText === liveText && last.awaiting === awaiting
      && sameButVotes(last.messages, messages)) return;
    if (stickRef.current && el) {
      el.scrollTop = el.scrollHeight;
      topRef.current = el.scrollTop;
    }
  }, [messages, liveText, awaiting]);

  const pin = useCallback(() => {
    stickRef.current = true;
    lastRef.current = null;
  }, []);

  return { bodyRef: setBody, pin, onBodyScroll };
}
