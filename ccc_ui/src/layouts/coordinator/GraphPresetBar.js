import React, { useState, useCallback } from 'react';

/**
 * Save / Save As / Load controls for the Agent Execution Graph. Presets persist
 * via the coordinator's /api/graphs store (see useGraphPresets), so a drawn
 * graph can be named, reloaded, and reused across patterns. `onSaveGraph(name)`
 * saves under an explicit name (Save As) or, when called with no name, in place
 * under the currently-loaded preset. `onLoadGraph(name)` hydrates a preset.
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

  const run = useCallback(async (fn) => {
    setBusy(true);
    try { await fn(); }
    finally { setBusy(false); }
  }, []);

  const promptSave = useCallback((seed) => {
    const name = window.prompt('Save Agent Execution Graph as:', seed || '');
    const trimmed = name && name.trim();
    if (trimmed) run(() => onSaveGraph(trimmed));
  }, [onSaveGraph, run]);

  // Save in place when a named preset is loaded; otherwise prompt for a name.
  const save = useCallback(() => {
    if (loadedGraphName) run(() => onSaveGraph());
    else promptSave('');
  }, [loadedGraphName, onSaveGraph, promptSave, run]);

  const onPick = useCallback((e) => {
    const name = e.target.value;
    if (name) run(() => onLoadGraph(name));
  }, [onLoadGraph, run]);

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
