import React, { useState, useEffect } from 'react';
import { MODELS, BACKENDS, shortModel } from './coordinatorData';
import { offerMlxInUi, selectableBackends } from '../../utils/hostPlatform';

// Normalise a catalogue entry into a select option. Live models are objects
// ({ name, path, backend }); the static fallback is a bare string. The option's
// `value` is the absolute path so launch sends a valid local path, and `backend`
// (when present) lets the model choice drive the inference backend.
const toOption = (m) =>
  typeof m === 'string'
    ? { value: m, label: m }
    : { value: m.path || m.name, label: m.name || shortModel(m.path), backend: m.backend };

/**
 * Edit Agent modal — name, model, role/prompt, inference backend. `agent` is
 * the draft being edited (null when closed). Validates that a name is present
 * before committing; invalid saves surface an inline error rather than failing
 * silently.
 */
export default function EditAgentModal({ agent, models, onSave, onCancel }) {
  const [draft, setDraft] = useState(agent);
  const [error, setError] = useState('');

  useEffect(() => { setDraft(agent); setError(''); }, [agent]);

  if (!agent || !draft) return null;

  // Prefer the live model catalogue; fall back to the static list. Dedupe by
  // path (the scanner emits one entry per backend for the same dir) and always
  // keep the agent's current model selectable even if absent from the catalogue.
  const catalog = (models && models.length > 0) ? models : MODELS;
  const seen = new Set();
  const showMlx = offerMlxInUi();
  const options = catalog.map(toOption).filter((o) => {
    if (!o.value || seen.has(o.value)) return false;
    // Linux: hide MLX catalogue entries unless this agent already uses that path.
    if (!showMlx && o.backend === 'mlx' && o.value !== draft.model) return false;
    seen.add(o.value); return true;
  });
  if (draft.model && !seen.has(draft.model)) {
    options.unshift({ value: draft.model, label: shortModel(draft.model) || draft.model });
  }

  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  // Selecting a model also adopts its backend (an MLX dir vs a .gguf imply
  // different engines) so the two stay consistent; the radios still override.
  const onModelChange = (e) => {
    const value = e.target.value;
    const opt = options.find((o) => o.value === value);
    setDraft((d) => ({ ...d, model: value, backend: opt?.backend || d.backend }));
  };

  // Numeric fields: keep the raw string in the draft while typing (so the input
  // can be cleared), and coerce to a positive integer — or undefined — on save.
  const setNum = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));
  const parseNum = (v) => {
    if (v === '' || v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : NaN;
  };
  // Temperature is a float where 0 is a valid (deterministic) setting, so it
  // can't reuse the integer/positive coercion above — keep the fractional value
  // and only reject NaN/out-of-range.
  const parseTemp = (v) => {
    if (v === '' || v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  };

  const handleSave = () => {
    if (!draft.name.trim()) { setError('Agent name is required.'); return; }
    const context = parseNum(draft.context);
    const ctxCap  = parseNum(draft.ctx_cap);
    const temperature = parseTemp(draft.temperature);
    if (Number.isNaN(context) || (context !== undefined && context < 256)) {
      setError('Context must be a whole number ≥ 256 (tokens).'); return;
    }
    if (Number.isNaN(ctxCap) || (ctxCap !== undefined && ctxCap < 256)) {
      setError('Max KV cache must be a whole number ≥ 256 (tokens).'); return;
    }
    if (context !== undefined && ctxCap !== undefined && ctxCap < context) {
      setError('Max KV cache (ctx_cap) cannot be smaller than Context.'); return;
    }
    if (Number.isNaN(temperature) ||
        (temperature !== undefined && (temperature < 0 || temperature > 2))) {
      setError('Temperature must be a number between 0 and 2.'); return;
    }
    onSave({ ...draft, context, ctx_cap: ctxCap, temperature });
  };

  return (
    <div className="cf-modal-backdrop" onClick={onCancel}>
      <div className="cf-modal" role="dialog" aria-modal="true"
        aria-label="Edit agent" onClick={(e) => e.stopPropagation()}>
        <h2 className="cf-modal__title">Edit Agent</h2>

        <label className="cf-field">
          <span className="cf-field__label">Agent Name</span>
          <input className="cf-input" value={draft.name} onChange={set('name')} />
        </label>

        <label className="cf-field">
          <span className="cf-field__label">Model</span>
          <select className="cf-input cf-select" value={draft.model} onChange={onModelChange}>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>

        <div className="cf-backends__row">
          <label className="cf-field" style={{ flex: 1 }}>
            <span className="cf-field__label">Context (tokens)</span>
            <input className="cf-input" type="number" min={256} step={256}
              placeholder="model default"
              value={draft.context ?? ''} onChange={setNum('context')} />
          </label>
          <label className="cf-field" style={{ flex: 1 }}>
            <span className="cf-field__label">Max KV cache · ctx_cap</span>
            <input className="cf-input" type="number" min={256} step={256}
              placeholder="model default"
              value={draft.ctx_cap ?? ''} onChange={setNum('ctx_cap')} />
          </label>
        </div>
        <p className="cf-field__hint">
          Lower these to reduce projected memory (KV cache) when Launch is blocked for OOM risk.
        </p>

        <label className="cf-field">
          <span className="cf-field__label">Temperature</span>
          <input className="cf-input" type="number" min={0} max={2} step={0.1}
            placeholder="model default"
            value={draft.temperature ?? ''} onChange={setNum('temperature')} />
        </label>
        <p className="cf-field__hint">
          Sampling temperature (0–2). Lower is more deterministic; leave blank to use the model default.
        </p>

        <label className="cf-field">
          <span className="cf-field__label">Role / Prompt</span>
          <textarea className="cf-input cf-textarea" rows={3}
            value={draft.role} onChange={set('role')} />
        </label>

        <fieldset className="cf-field cf-backends">
          <legend className="cf-field__label">Inference Backend</legend>
          <div className="cf-backends__row">
            {selectableBackends(BACKENDS, { currentId: draft.backend }).map((b) => (
              <label key={b.id} className="cf-backend">
                <input
                  type="radio"
                  name="cf-backend"
                  checked={draft.backend === b.id}
                  onChange={() => setDraft((d) => ({ ...d, backend: b.id }))}
                />
                <span className={`cf-radio cf-radio--sm${draft.backend === b.id ? ' cf-radio--on' : ''}`} />
                {b.label}
              </label>
            ))}
          </div>
        </fieldset>

        {error && <p className="cf-modal__error">{error}</p>}

        <div className="cf-modal__actions">
          <button type="button" className="cf-btn cf-btn--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="cf-btn cf-btn--primary" onClick={handleSave}>
            Save Changes
          </button>
        </div>
      </div>
    </div>
  );
}
