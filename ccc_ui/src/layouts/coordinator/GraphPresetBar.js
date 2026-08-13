import React, { useState, useCallback } from 'react';
import { useToast } from '../../components/ToastManager';

/**
 * Save / Save As / Load controls for the Agent Execution Graph. Presets persist
 * via the coordinator's /api/graphs store (see useGraphPresets), so a drawn
 * graph can be named, reloaded, and reused across patterns. `onSaveGraph(name)`
 * saves under an explicit name (Save As) or, when called with no name, in place
 * under the currently-loaded preset. `onLoadGraph(name)` hydrates a preset.
 *
 * Both callbacks resolve false rather than throwing when the store is
 * unreachable, so this bar raises an error toast on that path — a save or load
 * the user clicked must never look like it worked when nothing happened.
 * Requires a <ToastProvider> above it (mounted at the app root in index.js).
 *
 * The ⚡ Override toggle decides what the LOADED graph does to the coordinator at
 * launch. Off (the default): the coordinator's stored defaults are left alone —
 * the pattern's base mode runs and its saved edges stay untouched. On: the graph
 * is registered as its own coordinator mode and activated, and its edges are
 * written through. Only meaningful while a named preset is loaded.
 */
export default function GraphPresetBar({
  savedGraphs = [], loadedGraphName, onSaveGraph, onLoadGraph,
  overrideMode = false, onToggleOverride, baseMode = '', effectiveMode = '',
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
    if (trimmed) runSave(() => onSaveGraph(trimmed), trimmed);
  }, [onSaveGraph, runSave]);

  // Save in place when a named preset is loaded; otherwise prompt for a name.
  // The in-place call stays argument-less so CoordinatorLayout's payloadFor can
  // still recognise it as a save over the loaded preset and keep its base_mode.
  const save = useCallback(() => {
    if (loadedGraphName) runSave(() => onSaveGraph(), loadedGraphName);
    else promptSave('');
  }, [loadedGraphName, onSaveGraph, promptSave, runSave]);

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
        <option value="">{savedGraphs.length ? 'Load graph…' : 'No saved graphs'}</option>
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
      {loadedGraphName && (
        <>
          <span className="cf-graph__loaded" title="Loaded graph">◆ {loadedGraphName}</span>
          <button type="button"
            className={`cf-btn cf-btn--ghost cf-btn--sm${overrideMode ? ' cf-btn--on' : ''}`}
            onClick={() => onToggleOverride?.(!overrideMode)}
            disabled={busy || !onToggleOverride}
            aria-pressed={overrideMode}
            title={overrideMode
              ? `Override ON — this graph runs as its own coordinator mode, replacing the "${baseMode}" default`
              : `Override OFF — the coordinator's "${baseMode}" defaults run unchanged`}>
            ⚡ Override Coordinator: {overrideMode ? 'ON' : 'OFF'}
          </button>
          {/* Say what will actually run BEFORE the user leaves for Workspace
              Prompt — the coordinator's active mode is only visible after launch. */}
          <span className={`cf-graph__effmode${overrideMode ? ' cf-graph__effmode--on' : ''}`}>
            → launches as <strong>{effectiveMode || baseMode}</strong>
          </span>
        </>
      )}
    </div>
  );
}
