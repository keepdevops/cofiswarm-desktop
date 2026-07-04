import React from 'react';
import { PATTERNS, PATTERN_ICONS } from './coordinatorData';

/**
 * Step 1 — "Choose Coordinator Pattern". A responsive grid of selectable
 * pattern cards (single-select radio) and a Configure Pattern CTA that is
 * disabled until one is chosen.
 */
export default function PatternPicker({ selected, onSelect, onNext }) {
  return (
    <div className="cf-screen cf-patterns">
      <header className="cf-hero">
        <h1 className="cf-hero__title">Choose Coordinator Pattern</h1>
        <p className="cf-hero__sub">
          Select <strong>one</strong> architecture pattern. It defines how agents
          will collaborate.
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
              onClick={() => onSelect(p.id)}
            >
              <span className="cf-pattern-card__info" aria-hidden="true">i</span>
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

      <footer className="cf-patterns__footer">
        <button
          type="button"
          className="cf-btn cf-btn--primary cf-btn--lg"
          disabled={!selected}
          onClick={onNext}
        >
          Configure Pattern <span aria-hidden="true">→</span>
        </button>
      </footer>
    </div>
  );
}
