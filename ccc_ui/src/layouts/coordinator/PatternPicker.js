import React, { useState, useCallback } from 'react';
import { PATTERNS, PATTERN_ICONS } from './coordinatorData';
import PatternRoutingModal from './PatternRoutingModal';

/**
 * Step 1 — "Choose Coordinator". A responsive grid of selectable
 * pattern cards (single-select radio) and a Configure Pattern CTA that is
 * disabled until one is chosen. Selecting a card also opens a routing popup
 * documenting which synthesis-tagged agents the pattern's base mode reaches
 * (the scout / mlx-scout finding — see PatternRoutingModal).
 */
export default function PatternPicker({ selected, onSelect, onNext, agents = [], edges = null }) {
  // Pattern whose routing note is open. Distinct from `selected` so dismissing
  // the popup never clears the actual choice.
  const [noteFor, setNoteFor] = useState(null);

  const pick = useCallback((id) => {
    onSelect(id);
    setNoteFor(id);
  }, [onSelect]);

  return (
    <div className="cf-screen cf-patterns">
      <div className="cf-patterns__top">
        <button
          type="button"
          className="cf-btn cf-btn--primary"
          disabled={!selected}
          onClick={onNext}
        >
          Configure Agents <span aria-hidden="true">→</span>
        </button>
      </div>

      <header className="cf-hero">
        <h1 className="cf-hero__title">Choose Coordinator</h1>
        <p className="cf-hero__sub">
          It defines how agents will collaborate.
        </p>
      </header>

      <div className="cf-pattern-grid" role="radiogroup" aria-label="Coordinator pattern">
        {PATTERNS.map((p) => {
          const Icon = PATTERN_ICONS[p.id];
          const active = selected === p.id;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`cf-pattern-card${active ? ' cf-pattern-card--active' : ''}`}
              onClick={() => pick(p.id)}
            >
              <span className="cf-pattern-card__head">
                <span className="cf-pattern-card__icon">{Icon ? <Icon /> : null}</span>
                <span className="cf-pattern-card__name">{p.name}</span>
              </span>
              <span className="cf-pattern-card__desc">{p.desc}</span>
              <span className="cf-pattern-card__select">
                <span className={`cf-radio${active ? ' cf-radio--on' : ''}`} />
                Select
              </span>
            </button>
          );
        })}
      </div>

      <PatternRoutingModal patternId={noteFor} agents={agents} edges={edges} onClose={() => setNoteFor(null)} />
    </div>
  );
}
