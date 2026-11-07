import React, { useState, useCallback } from 'react';
import { useToast } from '../../components/ToastManager';
import { describeLaunchTarget, isReservedGraphName } from './coordinatorLaunchTarget';

const MAX_GRAPH_NAME = 100;

/**
 * Save / Save As / Load controls for the Agent Execution Graph. Presets persist
 * via the coordinator's /api/graphs store (see useGraphPresets), so a drawn
 * graph can be named, reloaded, and reused across patterns. `onSaveGraph(name)`
 * saves under an explicit name (Save As) or, when called with no name, in place
 * under the currently-loaded preset. `onLoadGraph(name)` hydrates a preset.
 * `onDeleteGraph(name)` removes that one saved name from the store.
 *
 * Both callbacks resolve false rather than throwing when the store is
 * unreachable, so this bar raises an error toast on that path — a save or load
 * the user clicked must never look like it worked when nothing happened.
 * Requires a <ToastProvider> above it (mounted at the app root in index.js).
 *
 * The label shows what Launch will run: a built-in mode, or a graph mode and its
 * base (see coordinatorLaunchTarget).
 */
export default function GraphPresetBar({
  savedGraphs = [], loadedGraphName, onSaveGraph, onLoadGraph, onDeleteGraph,
  launchTarget = null, presetsFetched = true,
}) {
  const [busy, setBusy] = useState(false);
  const showToast = useToast();

  /**
   * Run a preset-store call and SURFACE its failure. Presets live in the
   * coordinator's /api/graphs store, so both save and load fail outright
   * whenever the coordinator is down — but they only resolve `false` and log,
   * which this bar used to discard. The control cleared its busy state and the
   * graph looked saved (or loaded) when nothing had happened.
   *
   * A throw is caught too: these callbacks are best-effort by convention only,
   * and an unhandled rejection here would be just as invisible as a false.
   *
   * `hint` is per-verb because the failure modes differ — a save can only fail
   * on the store, a load can also name a graph that no longer exists.
   */
  const runGuarded = useCallback(async (fn, verb, label, hint) => {
    setBusy(true);
    try {
      if (await fn() === false) {
        showToast(`Couldn't ${verb} graph "${label}" — ${hint}. `
          + 'See the console for details.', 'error');
      }
    } catch (err) {
      console.error(`GraphPresetBar: ${verb} threw:`, err);
      showToast(`Couldn't ${verb} graph "${label}" — ${err.message || 'unexpected error'}.`, 'error');
    } finally {
      setBusy(false);
    }
  }, [showToast]);

  const runSave = useCallback((fn, label) => runGuarded(
    fn, 'save', label, "the coordinator's graph store is unavailable"), [runGuarded]);

  const promptSave = useCallback((seed) => {
    const name = window.prompt('Save Agent Execution Graph as:', seed || '');
    const trimmed = name && name.trim();
    if (!trimmed) return;
    // The store addresses a graph by name in its URL, which rules these out.
    if (trimmed.includes('/') || trimmed.length > MAX_GRAPH_NAME) {
      const why = trimmed.includes('/') ? 'can\'t contain a "/"'
        : `is too long (${trimmed.length} characters, ${MAX_GRAPH_NAME} at most)`;
      console.error(`GraphPresetBar: refused graph name: ${why}`);
      showToast(`A graph name ${why}. Pick another name.`, 'error');
      return;
    }
    // The coordinator never promotes these to a mode, so the graph would launch
    // as the plain base mode with its edges dropped. Refuse at save time.
    if (isReservedGraphName(trimmed)) {
      console.error(`GraphPresetBar: refused reserved graph name "${trimmed}"`);
      showToast(`"${trimmed}" is reserved — pick another name for this graph.`, 'error');
      return;
    }
    // Launch overwrites the scratch graph-<pattern> on every unsaved launch.
    if (trimmed.startsWith('graph-')) {
      console.error(`GraphPresetBar: refused scratch-prefixed graph name "${trimmed}"`);
      showToast(`"${trimmed}" is reserved for unsaved launches — pick another name for this graph.`, 'error');
      return;
    }
    const overwrites = trimmed !== loadedGraphName && savedGraphs.some((g) => g.name === trimmed);
    if (overwrites && !window.confirm(`Replace the saved graph "${trimmed}"? This can't be undone.`)) return;
    runSave(() => onSaveGraph(trimmed), trimmed);
  }, [loadedGraphName, onSaveGraph, runSave, savedGraphs, showToast]);

  // Save in place when a named preset is loaded; otherwise prompt for a name.
  // The in-place call stays argument-less so CoordinatorLayout's payloadFor can
  // still recognise it as a save over the loaded preset and keep its base_mode.
  const save = useCallback(() => {
    if (loadedGraphName) runSave(() => onSaveGraph(), loadedGraphName);
    else promptSave('');
  }, [loadedGraphName, onSaveGraph, promptSave, runSave]);

  // Only the loaded name. A disabled control with no loaded graph cannot fire,
  // and the callback is handed that name alone — never the rest of the list.
  const remove = useCallback(() => {
    if (!loadedGraphName || !onDeleteGraph) return;
    if (!window.confirm(`Delete the saved graph "${loadedGraphName}"? This can't be undone.`)) return;
    runGuarded(() => onDeleteGraph(loadedGraphName), 'delete', loadedGraphName,
      "the coordinator's graph store is unavailable");
  }, [loadedGraphName, onDeleteGraph, runGuarded]);

  const onPick = useCallback((e) => {
    const name = e.target.value;
    if (!name) return;
    runGuarded(() => onLoadGraph(name), 'load', name,
      'the graph store is unavailable, or that graph no longer exists');
  }, [onLoadGraph, runGuarded]);

  return (
    <div className="cf-graph__presets">
      <select className="cf-graph__load" value={loadedGraphName || ''}
        onChange={onPick} disabled={busy} title="Load a saved graph">
        <option value="">
          {!presetsFetched
            ? 'Loading graphs…'
            : (savedGraphs.length ? 'Load graph…' : 'No saved graphs')}
        </option>
        {savedGraphs.map((g) => (
          <option key={g.name} value={g.name}>{g.name}</option>
        ))}
      </select>
      <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm"
        onClick={save} disabled={busy} title="Save the current graph">
        💾 Save{loadedGraphName ? '' : '…'}
      </button>
      <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm"
        onClick={() => promptSave(loadedGraphName)} disabled={busy}
        title="Save as a new named graph">
        Save As…
      </button>
      {onDeleteGraph && (
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm"
          onClick={remove} disabled={busy || !loadedGraphName}
          title={loadedGraphName
            ? `Delete saved graph ${loadedGraphName}`
            : 'Delete the loaded saved graph'}>
          Delete
        </button>
      )}
      {loadedGraphName && (
        <span className="cf-graph__loaded" title="Loaded graph">◆ {loadedGraphName}</span>
      )}
      {launchTarget && (
        <span className={'cf-graph__effmode cf-graph__effmode--on'
          + (launchTarget.kind === 'graph' ? ' cf-graph__effmode--graph' : '')}
          title={launchTarget.kind === 'graph'
            ? 'Runs the drawn graph as its own mode'
            : 'Runs the built-in mode; no graph edges are sent'}>
          → launches as <strong>{describeLaunchTarget(launchTarget)}</strong>
        </span>
      )}
    </div>
  );
}
