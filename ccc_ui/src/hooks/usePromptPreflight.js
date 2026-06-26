import { useEffect, useRef, useState } from 'react';
import { simulatePrompt } from '../api/simulateApi';

const DEBOUNCE_MS = 450;
const MIN_CHARS = 8; // below this a prompt can't overflow — skip the round-trip

/**
 * Debounced pre-flight scan of the current prompt against the active swarm.
 * Calls POST /api/simulate as the user types and returns:
 *   { preflight, checking, error }
 * where `preflight` is the coordinator estimate (or null when idle/too short).
 *
 * Stale requests are aborted on each keystroke; failures are logged (never
 * silent) and surfaced via `error` so the badge can show a degraded state
 * rather than a false "fits".
 */
export function usePromptPreflight(prompt, { enabled = true } = {}) {
  const [preflight, setPreflight] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);

  useEffect(() => {
    const text = (prompt || '').trim();
    if (!enabled || text.length < MIN_CHARS) {
      // Abort any in-flight simulate too: when a run starts (enabled → false)
      // a request dispatched just before would otherwise resolve and
      // repopulate `preflight`, re-showing the badge during the run.
      abortRef.current?.abort();
      setPreflight(null);
      setChecking(false);
      setError(null);
      return undefined;
    }

    setChecking(true);
    const timer = setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const result = await simulatePrompt(text, { signal: controller.signal });
        setPreflight(result);
        setError(null);
      } catch (err) {
        if (err.name === 'AbortError') return; // superseded by a newer keystroke
        console.error('[preflight] simulate failed:', err);
        setError(err);
        setPreflight(null);
      } finally {
        if (abortRef.current === controller) setChecking(false);
      }
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [prompt, enabled]);

  useEffect(() => () => abortRef.current?.abort(), []);

  return { preflight, checking, error };
}
