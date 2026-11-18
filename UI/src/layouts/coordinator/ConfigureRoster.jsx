import React from 'react';
import { shortModel } from './coordinatorData';

/**
 * Configure's left column: the roster list, kept in sync with the graph.
 * Presentational — ConfigureAgents owns the roster and the edit draft.
 */
export default function ConfigureRoster({ agents, missingModels, onAdd, onEdit, onDelete }) {
  return (
    <aside className="cf-roster">
      <div className="cf-roster__head">
        <h2 className="cf-roster__title">Agents in Workspace</h2>
        <span className="cf-roster__synced">Synced with graph</span>
      </div>
      <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm cf-roster__add"
        onClick={onAdd}>+ Add Agent</button>
      <ul className="cf-roster__list">
        {agents.map((a) => (
          <li key={a.id} className="cf-roster__item">
            <div className="cf-roster__meta">
              <span className="cf-roster__name">{a.name}</span>
              <span className="cf-roster__model" title={a.model}>{shortModel(a.model) || a.model}</span>
              {a.description && <span className="cf-roster__desc" title={a.description}>{a.description}</span>}
              {missingModels.has(a.id) && (
                <span className="cf-roster__warn" role="img" aria-label="Model missing from catalogue"
                  title="This model is not in the scanned catalogue — memory is estimated and launch will fail. Pick another in Edit.">⚠</span>
              )}
            </div>
            <div className="cf-roster__btns">
              <button type="button" className="cf-link" onClick={() => onEdit(a)}>
                ✎ Edit
              </button>
              <button type="button" className="cf-trash" aria-label={`Delete ${a.name}`}
                onClick={() => onDelete(a.id)}>🗑</button>
            </div>
          </li>
        ))}
      </ul>
      <p className="cf-roster__hint">
        ⓘ Add agents here or from the graph on the right — the list and graph stay in sync.
      </p>
    </aside>
  );
}
