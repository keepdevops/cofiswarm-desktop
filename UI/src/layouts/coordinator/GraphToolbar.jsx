import React from 'react';
import { clampRounds, MAX_ROUNDS } from './coordinatorTopology';

/**
 * The execution graph's tool row: Add Edge toggle, Add Node, the two resets,
 * Refresh Models, and the Rounds input for a cyclic graph. Presentational —
 * ConfigureAgents owns the edit-mode state and the handlers.
 */
export default function GraphToolbar({
  addEdgeMode, onToggleAddEdge, onAddNode, onResetGraph, canReset,
  onRestoreDefaults, onReloadModels, showRounds, rounds, onRoundsChange,
  showRouting = false, routingBlocked = false, runAll = false, onRunAllChange,
}) {
  return (
    <div className="cf-graph__tools">
      <button type="button"
        className={`cf-btn cf-btn--ghost cf-btn--sm${addEdgeMode ? ' cf-btn--on' : ''}`}
        onClick={onToggleAddEdge}>🔗 Add Edge</button>
      <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={onAddNode}>
        + Add Node</button>
      <button type="button" className="cf-btn cf-btn--warn cf-btn--sm" onClick={onResetGraph}
        disabled={!canReset}
        title="Re-apply the pattern's default relationships over the current agents">
        ↺ Reset to Pattern</button>
      <button type="button" className="cf-btn cf-btn--warn cf-btn--sm" onClick={onRestoreDefaults}
        title="Restore the default agents and relationships, discarding all changes">
        ⤺ Restore Defaults</button>
      {onReloadModels && (
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm"
          onClick={onReloadModels}
          title="Re-scan the models directory. The catalogue also refreshes when this window regains focus.">
          ↻ Refresh Models</button>
      )}
      {showRouting && routingBlocked && (
        <span className="cf-rounds">Routing needs an acyclic graph</span>
      )}
      {showRouting && !routingBlocked && (
        <label className="cf-rounds"
          title="Off: the router's classifier picks which candidates run. On: every candidate runs.">
          <input type="checkbox" checked={runAll}
            onChange={(e) => onRunAllChange?.(e.target.checked)} />
          Run all candidates
        </label>
      )}
      {showRounds && (
        <label className="cf-rounds" title="Bounded-iteration rounds for this cyclic graph (feedback loops replay up to this many times; a critic replying only SHIP ends them early)">
          ↻ Rounds
          <input type="number" min="1" max={MAX_ROUNDS} className="cf-rounds__input"
            value={rounds}
            onChange={(e) => onRoundsChange?.(clampRounds(parseInt(e.target.value, 10)))} />
        </label>
      )}
    </div>
  );
}
