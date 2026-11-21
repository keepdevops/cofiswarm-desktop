import { useEffect, useRef, useState } from 'react';
import { planConfigure } from '../../api/client';

const DEBOUNCE_MS = 300;
// Canvas-only keys: the proxy never reads them, so moving a node must not re-plan.
const LAYOUT_KEYS = ['x', 'y'];
const forProxy = (agents) => (agents ?? []).map((a) => {
  const rest = { ...a };
  for (const k of LAYOUT_KEYS) delete rest[k];
  return rest;
});
const NONE = { preview: null, problems: [], budget: null, error: null, offline: false, loading: false };

/**
 * The proxy's verdict on a roster, from POST /api/configure/plan: the one place
 * the backend/model rule and the memory budget live (the UI estimates nothing).
 *
 *   preview   {servers, stop, problems, budget} of a plan the proxy accepted, else null
 *   problems  [{agent, field, message}] — also present when the proxy refused
 *   budget    the memory budget — also present on the memory 422, so the panels
 *             can show the numbers it refused over; null when none was sent
 *   error     why there is no preview (a refusal, or the proxy being down)
 *   offline   true when the proxy could not be reached at all: nothing is shown
 *             as a number, and Launch must wait
 *   loading   a newer roster is waiting on, or in, its plan call
 *
 * The call is debounced; a newer roster's answer wins over a slower older one.
 * Never invent numbers: when the proxy is unreachable, the last answer is dropped.
 */
export function useConfigurePreview(agents) {
  const [state, setState] = useState(NONE);
  const latest = useRef(0);
  // Keyed on content, so a caller passing a fresh-but-equal array each render
  // does not re-plan (or loop).
  const sent = forProxy(agents);
  const key = JSON.stringify(sent);

  useEffect(() => {
    if (!Array.isArray(agents) || agents.length === 0) {
      latest.current += 1;
      setState(NONE);
      return undefined;
    }
    const ticket = ++latest.current;
    setState((s) => ({ ...s, loading: true }));
    const timer = setTimeout(async () => {
      try {
        const plan = await planConfigure(sent);
        if (ticket === latest.current) {
          setState({
            preview: plan, problems: plan.problems || [], budget: plan.budget ?? null,
            error: null, offline: false, loading: false,
          });
        }
      } catch (e) {
        console.error('useConfigurePreview: the proxy could not plan the roster:', e);
        if (ticket === latest.current) {
          setState({
            preview: null, problems: e.problems ?? [], budget: e.budget ?? null,
            error: e.message, offline: e.offline === true, loading: false,
          });
        }
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `agents` by content
  }, [key]);

  return state;
}
