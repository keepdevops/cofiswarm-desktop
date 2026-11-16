import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { rolesToAgents } from './coordinatorData';
import { patternTopology } from './coordinatorTopology';
import {
  applyAgentDraft, buildAgentDraft, clearAgentDraft, countAgentEdits, loadAgentDraft, saveAgentDraft,
} from './agentDrafts';

/**
 * Wizard roster for Configure.
 * Status not yet known (`onlineKnown` false — the first health check is still
 * in flight): empty and not ready.
 * Online: not ready until swarm-config settles, then the live roles.
 * Offline, or a failed/empty load: an empty roster, ready — the layout says
 * why it is empty. editAgents/editEdges bump graphEpoch; a pattern
 * restore compares that epoch and drops itself if the user has moved on.
 * `pendingEdits` counts the agents that differ from the loaded or last launched
 * roster; those edits are kept as a browser draft until Launch or Discard.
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
  const [baseAgents, setBaseAgents] = useState([]);
  const baseRef = useRef(baseAgents);
  const [draftReady, setDraftReady] = useState(false);

  const setBase = useCallback((list) => {
    baseRef.current = list;
    setBaseAgents(list);
  }, []);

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
    // A failed load has nothing to compare a draft with, so the draft is kept
    // for the next good load rather than applied or wiped.
    const draft = hasLive ? loadAgentDraft() : null;
    setBase(seeded);
    place(draft ? applyAgentDraft(seeded, draft) : seeded, pattern || 'orchestrator');
    setDraftReady(hasLive);
    liveSeededRef.current = true;
    setRosterReady(true);
  }, [online, onlineKnown, configLoaded, loadError, roles, roleModels, pattern, setBase]);

  const pendingEdits = useMemo(() => (
    draftReady ? countAgentEdits(baseAgents, agents) : 0
  ), [draftReady, baseAgents, agents]);

  useEffect(() => {
    if (!draftReady) return;
    if (pendingEdits > 0) saveAgentDraft(buildAgentDraft(baseAgents, agents));
    else clearAgentDraft();
  }, [draftReady, pendingEdits, baseAgents, agents]);

  // Back to the loaded or last launched roster. Edges are re-laid only when an
  // agent came or went, so hand-drawn edges survive discarding a field edit.
  const discardEdits = useCallback(() => {
    const base = baseRef.current;
    const positions = new Map(agents.map((a) => [a.id, a]));
    const sameRoster = base.length === agents.length && base.every((a) => positions.has(a.id));
    graphEpoch.current += 1;
    setAgents(base.map((a) => {
      const at = positions.get(a.id);
      return at ? { ...a, x: at.x, y: at.y } : a;
    }));
    if (!sameRoster) applyTopology(appliedPatternRef.current || pattern || 'orchestrator', base);
  }, [agents, applyTopology, pattern]);

  // Launch saved this roster: it is what a reload will now load.
  const markSaved = useCallback((list) => setBase(list), [setBase]);

  // Auto-fill sizes the roster to the machine. That is not a user edit, so the
  // base moves with it, and a context the user already changed is left alone.
  const fillAgents = useCallback((tuned) => {
    const wasById = new Map(baseRef.current.map((a) => [a.id, a]));
    setAgents((list) => list.map((a) => {
      const was = wasById.get(a.id);
      const edited = was && was.context !== a.context;
      return tuned[a.id] && !edited ? { ...a, ...tuned[a.id] } : a;
    }));
    setBase(baseRef.current.map((a) => (tuned[a.id] ? { ...a, ...tuned[a.id] } : a)));
  }, [setBase]);

  return {
    agents, setAgents, editAgents, edges, setEdges, editEdges, rosterReady,
    applyTopology, appliedPatternRef, bumpGraphEpoch, graphEpochNow,
    pendingEdits, discardEdits, markSaved, fillAgents, baseAgents,
  };
}
