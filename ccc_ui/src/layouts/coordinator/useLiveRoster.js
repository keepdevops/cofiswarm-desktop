import { useState, useCallback, useEffect, useRef } from 'react';
import { rolesToAgents } from './coordinatorData';
import { patternTopology } from './coordinatorTopology';

/**
 * Wizard roster for Configure.
 * Status not yet known (`onlineKnown` false — the first health check is still
 * in flight): empty and not ready.
 * Online: not ready until swarm-config settles, then the live roles.
 * Offline, or a failed/empty load: an empty roster, ready — the layout says
 * why it is empty. editAgents/editEdges bump graphEpoch; a pattern
 * restore compares that epoch and drops itself if the user has moved on.
 */
export function useLiveRoster({
  online, onlineKnown = true, pattern, roles, roleModels, configLoaded, loadError,
}) {
  const offline = onlineKnown && !online;
  const [agents, setAgents] = useState([]);
  const [edges, setEdges] = useState([]);
  const [rosterReady, setRosterReady] = useState(() => offline);
  const appliedPatternRef = useRef(null);
  const graphEpoch = useRef(0);
  const offlineSeededRef = useRef(false);
  const liveSeededRef = useRef(false);

  const bumpGraphEpoch = useCallback(() => {
    graphEpoch.current += 1;
    return graphEpoch.current;
  }, []);
  const graphEpochNow = useCallback(() => graphEpoch.current, []);

  const editAgents = useCallback((value) => {
    graphEpoch.current += 1;
    setAgents(value);
  }, []);
  const editEdges = useCallback((value) => {
    graphEpoch.current += 1;
    setEdges(value);
  }, []);

  // Re-lay edges and positions over an existing roster (pattern pick, reset).
  const applyTopology = useCallback((patternId, list = agents) => {
    const { edges: nextEdges, positions } = patternTopology(patternId, list);
    setEdges(nextEdges);
    setAgents((cur) => cur.map((a) => (positions[a.id] ? { ...a, ...positions[a.id] } : a)));
    appliedPatternRef.current = patternId;
  }, [agents]);

  useEffect(() => {
    const place = (list, patternId) => {
      const { edges: nextEdges, positions } = patternTopology(patternId, list);
      setEdges(nextEdges);
      setAgents(list.map((a) => (positions[a.id] ? { ...a, ...positions[a.id] } : a)));
      appliedPatternRef.current = patternId;
    };
    if (!onlineKnown) return;
    if (!online) {
      if (liveSeededRef.current || offlineSeededRef.current) return;
      place([], pattern || 'orchestrator');
      offlineSeededRef.current = true;
      setRosterReady(true);
      return;
    }
    if (liveSeededRef.current || !configLoaded) return;
    const hasLive = !loadError && Array.isArray(roles) && roles.length > 0;
    if (!hasLive) {
      console.error(loadError
        ? `CoordinatorLayout: roster load failed (${loadError}); roster left empty`
        : 'CoordinatorLayout: live roster empty after load; roster left empty');
    }
    const seeded = hasLive ? rolesToAgents(roles, roleModels) : [];
    place(seeded, pattern || 'orchestrator');
    liveSeededRef.current = true;
    setRosterReady(true);
  }, [online, onlineKnown, configLoaded, loadError, roles, roleModels, pattern]);

  return {
    agents, setAgents, editAgents, edges, setEdges, editEdges, rosterReady,
    applyTopology, appliedPatternRef, bumpGraphEpoch, graphEpochNow,
  };
}
