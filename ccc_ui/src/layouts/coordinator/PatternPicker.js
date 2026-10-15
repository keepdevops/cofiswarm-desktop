import React from 'react';
import { PATTERNS, PATTERN_ICONS } from './coordinatorData';

/**
 * Coordinator templates on the execution-graph canvas. Choosing one applies
 * that pattern's message pathways (patternTopology) to the roster in place.
 */
export default function PatternPicker({ selected, onSelect }) {
  return (
    <div className="cf-templates" role="radiogroup" aria-label="Coordinator pattern">
      {PATTERNS.map((p) => {
        const Icon = PATTERN_ICONS[p.id];
        const active = selected === p.id;
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={p.desc}
            className={`cf-template${active ? ' cf-template--active' : ''}`}
            onClick={() => onSelect(p.id)}
          >
            <span className="cf-template__icon" aria-hidden="true">{Icon ? <Icon /> : null}</span>
            {p.name}
          </button>
        );
      })}
    </div>
  );
}
