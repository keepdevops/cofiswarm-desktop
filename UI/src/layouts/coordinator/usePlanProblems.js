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
const NONE = { problems: [], error: null, loading: false };

/**
 * The proxy's verdict on a roster: `problems` ({agent, field, message}) from
 * POST /api/configure/plan, the one place the backend/model rule lives. The call
 * is debounced; a newer roster's answer wins over a slower older one. When the
 * proxy refuses the roster (400/422) the verdict it still sent rides on the
 * error; when it cannot answer at all `problems` is empty (nothing is blocked).
 * Either way `error` carries the reason, for the caller to show.
 */
export function usePlanProblems(agents) {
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
          setState({ problems: plan.problems || [], error: null, loading: false });
        }
      } catch (e) {
        console.error('usePlanProblems: the proxy could not judge the roster:', e);
        if (ticket === latest.current) {
          setState({ problems: e.problems ?? [], error: e.message, loading: false });
        }
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is `agents` by content
  }, [key]);

  return state;
}
