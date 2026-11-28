import { clampRounds } from './coordinatorTopology';
import { useState, useCallback } from 'react';
import {
  fetchGraphPresets, fetchGraphPreset, saveGraphPreset, deleteGraphPreset,
} from '../../api/client';
import { graphSnapshot, nodesToAgents, PATTERN_TO_MODE } from './coordinatorData';

// Per-pattern auto-saves share the /api/graphs store with user-named presets;
// this prefix namespaces them so the "Load graph" picker shows only the presets
// a user explicitly saved.
const PATTERN_PREFIX = 'pattern:';
const patternKey = (id) => `${PATTERN_PREFIX}${id}`;

// Map a preset's name-keyed {from,to} edges onto a roster. nodesToAgents sets
// node id === name, so restored edges reference the roster's ids directly.
function presetEdges(preset, roster) {
  const idByName = Object.fromEntries(roster.map((a) => [a.name, a.id]));
  return (Array.isArray(preset.edges) ? preset.edges : [])
    .map((e) => ({ from: idByName[e.from], to: idByName[e.to] }))
    .filter((e) => e.from && e.to)
    .map((e) => ({ id: `t:${e.from}->${e.to}`, from: e.from, to: e.to }));
}

// Canvas positions saved in a preset, by agent name.
function savedPositions(preset) {
  const nodes = Array.isArray(preset.nodes) ? preset.nodes : [];
  return new Map(nodes
    .filter((n) => Number.isFinite(n.x) && Number.isFinite(n.y))
    .map((n) => [n.name, { x: n.x, y: n.y }]));
}

const withPositions = (agents, positions) => agents.map((a) => (
  positions.has(a.name) ? { ...a, ...positions.get(a.name) } : a));

function routingOf(preset) {
  return ['route', 'router', 'max_select'].reduce(
    (acc, k) => (preset?.[k] === undefined ? acc : { ...acc, [k]: preset[k] }), {});
}

/**
 * Named execution-graph presets for the Coordinator wizard. Backs both the
 * per-pattern auto-restore (keyed by pattern id) and the explicit Save / Save As
 * / Load flow (keyed by a user name), via the ungated /api/graphs store — so all
 * 8 wizard patterns round-trip even though the coordinator has only 4 modes.
 */
export function useGraphPresets({ online, setAgents, setEdges, setRounds }) {
  const [loadedName, setLoadedName] = useState(null);
  // The loaded preset's OWN base_mode, so an in-place save doesn't rewrite it to
  // whatever pattern card happens to be selected (see payloadFor in the layout).
  const [loadedBase, setLoadedBase] = useState(null);
  // The loaded preset's route / router / max_select, so saving it again keeps them.
  const [loadedRouting, setLoadedRouting] = useState(null);
  const [presets, setPresets] = useState([]);
  // False until the first list attempt settles, so the picker does not claim
  // "No saved graphs" while the request is still in flight.
  const [presetsFetched, setPresetsFetched] = useState(false);

  const refresh = useCallback(async () => {
    if (!online) return;
    try {
      const all = await fetchGraphPresets();
      // Hide the per-pattern auto-saves — the picker lists user-named presets.
      setPresets(all.filter((g) => g && !String(g.name).startsWith(PATTERN_PREFIX)));
    } catch (err) { console.error('useGraphPresets: list failed:', err); }
    finally { setPresetsFetched(true); }
  }, [online]);

  // Build the stored preset payload from the current graph state.
  const payload = useCallback((pattern, agents, edges, rounds, hasCycle) => {
    const nameById = Object.fromEntries(agents.map((a) => [a.id, a.name]));
    const wire = edges
      .map((e) => ({ from: nameById[e.from], to: nameById[e.to] }))
      .filter((e) => e.from && e.to);
    return {
      base_mode: PATTERN_TO_MODE[pattern] || pattern,
      ...graphSnapshot(agents),
      edges: wire,
      ...(hasCycle ? { rounds } : {}),
    };
  }, []);

  // Restore a per-pattern auto-saved graph over the freshly-laid default
  // topology. Keeps the defaults when nothing is saved or the preset has no
  // edges. Does NOT change loadedName (an implicit pattern graph, not a named
  // preset). Best-effort.
  const restore = useCallback(async (patternId, roster, stillCurrent = () => true) => {
    if (!online) return null;
    try {
      const preset = await fetchGraphPreset(patternKey(patternId));
      if (!stillCurrent()) return null;
      if (!preset) return null;
      // Layout only: the user's agents and their settings are left alone, so an
      // edit survives a pattern switch. `load` is what replaces a roster.
      const positions = savedPositions(preset);
      if (positions.size) setAgents((current) => withPositions(current, positions));
      const edges = presetEdges(preset, roster);
      if (edges.length) setEdges(edges);
      if (Number.isInteger(preset.rounds) && preset.rounds >= 1) setRounds(clampRounds(preset.rounds));
      return preset.route || null;
    } catch (err) {
      console.error('useGraphPresets: restore failed:', err);
      return null;
    }
  }, [online, setAgents, setEdges, setRounds]);

  // Explicitly load a named preset — replaces roster + edges wholesale and marks
  // it as the loaded graph so a subsequent Save overwrites it in place.
  const load = useCallback(async (name, fallbackRoster, liveRoles = []) => {
    if (!name) return false;
    // Gated on `online` like saveAs, and reported the same way: this is
    // USER-INITIATED (the Load dropdown), so an offline pick must not silently
    // do nothing. Returns a boolean the bar turns into a toast.
    if (!online) {
      console.warn(`useGraphPresets: load of "${name}" skipped — coordinator offline, `
        + '/api/graphs is unavailable. Launch a swarm first.');
      return false;
    }
    try {
      const preset = await fetchGraphPreset(name);
      // Listed but gone — e.g. deleted by another session since the picker was
      // last refreshed. Distinct from offline, so log it distinctly.
      if (!preset) {
        console.error(`useGraphPresets: graph "${name}" not found in the store`);
        return false;
      }
      const nodes = Array.isArray(preset.nodes) ? preset.nodes : [];
      const roster = nodes.length ? nodesToAgents(nodes, liveRoles) : fallbackRoster;
      if (nodes.length) setAgents(roster);
      setEdges(presetEdges(preset, roster));
      if (Number.isInteger(preset.rounds) && preset.rounds >= 1) setRounds(clampRounds(preset.rounds));
      setLoadedName(name);
      setLoadedBase(preset.base_mode || null);
      setLoadedRouting(routingOf(preset));
      return true;
    } catch (err) {
      console.error('useGraphPresets: load failed:', err);
      return false;
    }
  }, [online, setAgents, setEdges, setRounds]);

  // Save under a user-chosen name (Save As, or Save-in-place when name is the
  // loaded preset). Returns true on success.
  // `load: false` writes the preset without marking it loaded (scratch graph modes).
  const saveAs = useCallback(async (name, graphPayload, { load = true, force = false } = {}) => {
    if (!name) return false;
    // Gated on `online` like refresh/restore/load: presets live in the
    // coordinator's /api/graphs store, so with the coordinator down this POST can
    // only ever 503. Ungated, 💾 Save looked like it worked — the button cleared
    // its busy state, the `false` return was discarded by the caller, and the
    // only trace was a generic fetch error in the console.
    //
    // Logged rather than bare-returned like its siblings, because this one is
    // USER-INITIATED: refresh/restore run ambiently and have nothing to explain,
    // but a Save the user clicked must never disappear without a reason on the
    // record (no silent failures).
    // `force: true` skips this gate: the launch path has just confirmed the
    // coordinator is up while the `online` prop may still be the stale pre-launch value.
    if (!online && !force) {
      console.warn(`useGraphPresets: save of "${name}" skipped — coordinator offline, `
        + '/api/graphs is unavailable. Launch a swarm first.');
      return false;
    }
    try {
      await saveGraphPreset(name, graphPayload);
      if (load) setLoadedName(name);
      // Save As under a NEW name re-bases: the payload just written becomes this
      // preset's base, so a later in-place save can't carry the old one over.
      if (load) {
        setLoadedBase(graphPayload?.base_mode || null);
        setLoadedRouting(routingOf(graphPayload));
      }
      await refresh();
      return true;
    } catch (err) {
      console.error('useGraphPresets: save failed:', err);
      return false;
    }
  }, [online, refresh]);

  // Remove one user-named preset. Clears the loaded badge only when that name
  // is the one on the canvas, so deleting a different graph cannot un-load it.
  const remove = useCallback(async (name) => {
    if (!name) return false;
    if (!online) {
      console.warn(`useGraphPresets: delete of "${name}" skipped — coordinator offline, `
        + '/api/graphs is unavailable. Launch a swarm first.');
      return false;
    }
    try {
      await deleteGraphPreset(name);
      if (loadedName === name) {
        setLoadedName(null);
        setLoadedBase(null);
        setLoadedRouting(null);
      }
      await refresh();
      return true;
    } catch (err) {
      console.error('useGraphPresets: delete failed:', err);
      return false;
    }
  }, [online, loadedName, refresh]);

  // Per-pattern auto-save (keyed by pattern id) so the drawn graph survives a
  // reload. Independent of the named-preset flow; leaves loadedName untouched.
  const autosave = useCallback(async (patternId, graphPayload) => {
    try { await saveGraphPreset(patternKey(patternId), graphPayload); }
    catch (err) { console.error('useGraphPresets: autosave failed:', err); }
  }, []);

  return {
    loadedName, setLoadedName, setLoadedRouting, loadedBase, loadedRouting, presets, presetsFetched, refresh,
    payload, restore, load, saveAs, remove, autosave,
  };
}
