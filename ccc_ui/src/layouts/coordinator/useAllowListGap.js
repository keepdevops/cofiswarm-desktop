import { useState, useEffect } from 'react';
import { PATTERN_TO_MODE } from './coordinatorData';
import { allowListGap } from './routingNotes';
import { fetchModeAgents } from '../../api/modesApi';

/**
 * Fetches the selected pattern's base-mode allow-list and returns the set of
 * roster agent ids that list currently excludes (see routingNotes.allowListGap).
 * These are deployed-but-would-not-fire agents under the LIVE coordinator config
 * — cascade/pipeline ship a curated subset. handleLaunch reconciles the list to
 * the full roster, so this naturally clears after a launch; until then it warns
 * the roster which agents the current mode config would drop.
 *
 * Returns { excludedIds: Set<string>, error: boolean }. Fails soft: offline, a
 * missing base mode, or a fetch error yields an empty set (no false warnings),
 * with `error` true only when a fetch actually rejected.
 * `fetchList` is injectable for tests (defaults to the real endpoint).
 */
export function useAllowListGap(patternId, agents = [], online = true, fetchList = fetchModeAgents) {
  const [excludedIds, setExcludedIds] = useState(() => new Set());
  const [error, setError] = useState(false);

  // Membership key: re-fetch when the pattern or the roster's names change, but
  // not on every position/model edit (which don't affect allow-list membership).
  const names = agents.map((a) => a && a.name).filter(Boolean).join('|');

  useEffect(() => {
    setError(false);
    const mode = PATTERN_TO_MODE[patternId];
    if (!online || !mode || typeof fetchList !== 'function') {
      setExcludedIds(new Set());
      return undefined;
    }
    let cancelled = false;
    Promise.resolve(fetchList(mode))
      .then((data) => {
        if (cancelled) return;
        const synth = typeof data?.synthesizer === 'string' ? data.synthesizer : null;
        const gap = allowListGap(agents, data?.agents, synth);
        setExcludedIds(new Set(gap.map((a) => a.id)));
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('useAllowListGap: allow-list fetch failed:', err);
        setExcludedIds(new Set());
        setError(true);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patternId, names, online, fetchList]);

  return { excludedIds, error };
}
