import { useEffect, useRef, useState } from 'react';
import { planConfigure } from '../../api/client';

const DEBOUNCE_MS = 300;
const RETRY_MS = 5000;  // while the proxy is unreachable, ask again at this pace
// Canvas-only keys: the proxy never reads them, so moving a node must not re-plan.
const LAYOUT_KEYS = ['x', 'y'];
const forProxy = (agents) => (agents ?? []).map((a) => {
  const rest = { ...a };
  for (const k of LAYOUT_KEYS) delete rest[k];
  return rest;
});
const NONE = {
  preview: null, problems: [], budget: null, error: null, offline: false, loading: false,
  refused: false, unjudged: null, unreachable: false,
};
// The proxy could not be reached: no numbers, and Launch must wait.
const OFFLINE = { ...NONE, offline: true, error: 'The proxy is offline.' };

/**
 * The proxy's verdict on a roster, from POST /api/configure/plan: the one place
 * the backend/model rule and the memory budget live (the UI estimates nothing).
 *
 *   preview   {servers, stop, problems, budget} of a plan the proxy accepted, else null
 *   problems  [{agent, field, message}] — also present when the proxy refused
 *   budget    the memory budget — also present on the memory 422, so the panels
 *             can show the numbers it refused over; null when none was sent
 *   error     why there is no preview (a refusal, or the proxy being down)
 *   refused   the proxy refused on memory (422 with a budget): Launch will refuse
 *   unjudged  the error text when the plan could not judge at all (no budget, no
 *             problems: a 400 or an offline proxy), else null
 *   unreachable  a plan call itself found no proxy (`online` false alone is the
 *             coordinator's health, down before a first Launch, which must stay possible)
 *   offline   true when the proxy could not be reached at all: nothing is shown
 *             as a number, and Launch must wait
 *   loading   a newer roster is waiting on, or in, its plan call
 *
 * `online` (false = the app knows the proxy is down) drops any answer and reports
 * offline; false to true re-plans at once. While offline the same roster is
 * retried every 5 s, so a proxy that comes back is noticed without an edit.
 * The call is debounced; a newer roster's answer wins over a slower older one.
 * Never invent numbers: when the proxy is unreachable, the last answer is dropped.
 */
export function useConfigurePreview(agents, online = true, enabled = true) {
  const [state, setState] = useState(NONE);
  const latest = useRef(0);
  const wasDown = useRef(false);
  // Keyed on content, so a caller passing a fresh-but-equal array each render
  // does not re-plan (or loop).
  const sent = forProxy(agents);
  const key = JSON.stringify(sent);
  const down = online === false;

  useEffect(() => {
    if (!enabled) return undefined;
    const ticket = ++latest.current;
    if (down) {
      wasDown.current = true;
      setState(OFFLINE);
      return undefined;
    }
    if (!Array.isArray(agents) || agents.length === 0) {
      wasDown.current = false;
      setState(NONE);
      return undefined;
    }
    const delay = wasDown.current ? 0 : DEBOUNCE_MS;
    wasDown.current = false;
    let timer;
    let loggedStreak = false;
    const run = async () => {
      try {
        const plan = await planConfigure(sent);
        if (ticket !== latest.current) return;
        loggedStreak = false;
        setState({ ...NONE, preview: plan, problems: plan.problems || [], budget: plan.budget ?? null });
      } catch (e) {
        if (!loggedStreak) console.error('useConfigurePreview: the proxy could not plan the roster:', e);
        loggedStreak = true;
        if (ticket !== latest.current) return;
        const problems = e.problems ?? [];
        const budget = e.budget ?? null;
        setState({
          ...NONE, problems, budget, error: e.message, offline: e.offline === true, unreachable: e.offline === true,
          refused: e.status === 422 && budget !== null,
          unjudged: budget === null && problems.length === 0 ? e.message : null,
        });
        if (e.offline === true) timer = setTimeout(run, RETRY_MS);
      }
    };
    setState((s) => ({ ...s, loading: true }));
    timer = setTimeout(run, delay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `agents` by content
  }, [key, down, enabled]);

  return state;
}

/** The parent's plan when it has one, otherwise this component asks itself. */
export function usePreviewOr(external, agents, online) {
  const own = useConfigurePreview(agents, online, external == null);
  return external || own;
}
