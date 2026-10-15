import React, { useState, useCallback } from 'react';

/**
 * Save / Save As / Load controls for the Agent Execution Graph. Presets persist
 * via the coordinator's /api/graphs store (see useGraphPresets), so a drawn
 * graph can be named, reloaded, and reused across patterns. `onSaveGraph(name)`
 * saves under an explicit name (Save As) or, when called with no name, in place
 * under the currently-loaded preset. `onLoadGraph(name)` hydrates a preset.
 *
 * A loaded named graph launches as its own coordinator mode. The label shows
 * the mode this canvas will actually run.
 */
export default function GraphPresetBar({
  savedGraphs = [], loadedGraphName, onSaveGraph, onLoadGraph, effectiveMode = '',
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
        <span className="cf-graph__loaded" title="Loaded graph">◆ {loadedGraphName}</span>
      )}
      {effectiveMode && (
        <span className="cf-graph__effmode cf-graph__effmode--on">
          → launches as <strong>{effectiveMode}</strong>
        </span>
      )}
    </div>
  );
}
