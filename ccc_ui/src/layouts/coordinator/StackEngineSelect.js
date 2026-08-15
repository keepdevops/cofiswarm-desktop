import React from 'react';
import { BACKENDS, normalizeBackend, DEFAULT_BACKEND } from './coordinatorData';
import { selectableBackends } from '../../utils/hostPlatform';

/**
 * Stack-wide inference engine.
 *
 * The engines cannot share a GPU: vLLM claims its --gpu-memory-utilization
 * slice of TOTAL VRAM up front, while llama.cpp offloads into whatever is left,
 * so on a single card the engine is a property of the whole stack rather than
 * of one agent. This control makes that the primary choice and bulk-applies it.
 *
 * Per-agent overrides still exist in EditAgentModal, and the layout engine does
 * support mixing (computeLayout keys port groups by engine) — a mixed roster is
 * legitimate on a machine with the VRAM for it, so it is shown honestly as
 * "Mixed" rather than silently rewritten.
 */
export function currentEngine(agents) {
  const ids = new Set(
    (agents || []).map((a) => normalizeBackend(a.backend) || DEFAULT_BACKEND),
  );
  if (ids.size === 0) return DEFAULT_BACKEND;
  if (ids.size === 1) return [...ids][0];
  return 'mixed';
}

export default function StackEngineSelect({ agents, onSelect, disabled = false }) {
  const active = currentEngine(agents);
  const count = (agents || []).length;
  // Linux omits MLX as a choice. A saved all-mlx roster still reports mlx
  // (or mixed) honestly — we do not rewrite agents to clear it.
  const offered = selectableBackends(BACKENDS);
  const mlxHidden = active === 'mlx' && !offered.some((b) => b.id === 'mlx');
  const mixedNote = active === 'mixed' || mlxHidden;

  return (
    <div className="cf-stack-engine" role="group" aria-label="Stack inference engine">
      <span className="cf-stack-engine__label">Stack engine</span>
      <div className="cf-stack-engine__row">
        {offered.map((b) => (
          <button
            key={b.id}
            type="button"
            disabled={disabled}
            aria-pressed={active === b.id}
            className={`cf-btn cf-btn--seg${active === b.id ? ' cf-btn--seg-on' : ''}`}
            onClick={() => onSelect(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>
      <span className="cf-stack-engine__note">
        {mixedNote
          ? `Mixed across ${count} agents — each engine reserves its own VRAM, so `
            + 'this only fits a card with room for both.'
          : `All ${count} agents run on this engine. Switching rewrites every agent; `
            + 'models are per-engine, so re-check model assignments after.'}
      </span>
    </div>
  );
}
