import React, { useState, useEffect, useMemo } from 'react';
import { BACKENDS, shortModel } from './coordinatorData';
import useDialogDismiss from '../../hooks/useDialogDismiss';
import PromptField from './PromptField';
import { backendFixHint } from './backendModelCheck';
import { useConfigurePreview } from './useConfigurePreview';

// The range POST /api/configure accepts (proxy_configure_agent_check.h), so an
// edit the dialog allows never fails at Launch.
const CONTEXT_MIN = 512;
const CONTEXT_MAX = 262144;

// Normalise a catalogue entry into a select option. Live models are objects
// ({ name, path, backend }); the static fallback is a bare string. The option's
// `value` is the absolute path so launch sends a valid local path, and `backend`
// (when present) lets the model choice drive the inference backend.
// The names the router can address: its plan parser reads an agent name as
// /^[A-Za-z][A-Za-z0-9_-]*/ (router_plan_parse.cpp), so anything else is a name
// no plan can ever route to.
export const AGENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

const NO_ROSTER = [];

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
export default function EditAgentModal({ agent, models, roster = NO_ROSTER, takenNames = [], onSave, onCancel }) {
  const [draft, setDraft] = useState(agent);
  const [error, setError] = useState('');

  useEffect(() => { setDraft(agent); setError(''); }, [agent]);
  const dialogRef = useDialogDismiss(!!(agent && draft), onCancel);

  // The proxy judges the whole draft roster (the edit substituted in), so the
  // backend/model rule stays in one place; this dialog only shows its verdict
  // on this agent. With the proxy unreachable no problem is shown.
  const draftRoster = useMemo(() => {
    if (!agent || !draft) return [];
    const others = roster.filter((a) => a.id !== agent.id);
    return [...others, draft];
  }, [roster, agent, draft]);
  const { problems, unjudged: planError } = useConfigurePreview(draftRoster);

  if (!agent || !draft) return null;

  // The live model catalogue only — no stand-in list. Dedupe by path (the
  // scanner emits one entry per backend for the same dir) and always keep the
  // agent's current model selectable even if absent from the catalogue.
  const catalog = Array.isArray(models) ? models : [];
  const seen = new Set();
  const options = catalog.map(toOption).filter((o) => {
    if (!o.value || seen.has(o.value)) return false;
    seen.add(o.value); return true;
  });
  if (draft.model && !seen.has(draft.model)) {
    options.unshift({ value: draft.model, label: shortModel(draft.model) || draft.model });
  }

  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));
  // A backend that cannot load the chosen model fails the proxy pre-flight at
  // Launch; say so here, while the model can still be changed.
  const mismatch = problems.find((p) => p.agent === draft.name)?.message;
  const mismatchText = mismatch && `${mismatch} ${backendFixHint(draft.backend, catalog)}`;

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
    const name = draft.name.trim();
    if (!name) { setError('Agent name is required.'); return; }
    // Only a new name is checked, so an agent saved under an older style still edits.
    if (name !== agent.name && !AGENT_NAME_RE.test(name)) {
      setError('Agent name must start with a letter and use only letters, digits, - or _ '
        + '(up to 40 characters).'); return;
    }
    if (name !== agent.name && takenNames.includes(name)) {
      setError('Another agent already has that name.'); return;
    }
    if (!String(draft.role ?? '').trim()) { setError('Role / Prompt is required.'); return; }
    // The reason is already shown under Inference Backend; don't repeat it.
    if (mismatchText) { setError('Fix the model or backend above before saving.'); return; }
    const context = parseNum(draft.context);
    const ctxCap  = parseNum(draft.ctx_cap);
    const temperature = parseTemp(draft.temperature);
    if (context === undefined && agent.context != null) {
      setError('Context is required (the agent cannot launch without one).'); return;
    }
    if (Number.isNaN(context)
        || (context !== undefined && (context < CONTEXT_MIN || context > CONTEXT_MAX))) {
      setError(`Context must be a whole number from ${CONTEXT_MIN} to ${CONTEXT_MAX} (tokens).`); return;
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
    // A Context changed here is the user's choice, so auto-fill must not raise it.
    const pinned = context !== agent.context ? { context_pinned: true } : {};
    onSave({ ...draft, ...pinned, name, context, ctx_cap: ctxCap, temperature });
  };

  return (
    <div className="cf-modal-backdrop" onClick={onCancel}>
      <div className="cf-modal" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true"
        aria-label="Edit agent" onClick={(e) => e.stopPropagation()}>
        <h2 className="cf-modal__title">Edit Agent</h2>

        <label className="cf-field">
          <span className="cf-field__label">Agent Name</span>
          <input className="cf-input" value={draft.name} onChange={set('name')} />
        </label>

        <label className="cf-field">
          <span className="cf-field__label">Model</span>
          <select className="cf-input cf-select" value={draft.model} onChange={onModelChange}>
            {!options.length && <option value="">No models in the catalogue</option>}
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>

        <div className="cf-backends__row">
          <label className="cf-field" style={{ flex: 1 }}>
            <span className="cf-field__label">Context (tokens)</span>
            <input className="cf-input" type="number" min={CONTEXT_MIN} max={CONTEXT_MAX} step={256}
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
          Lower these to reduce projected memory (KV cache) when the proxy refuses a launch for memory.
        </p>

        <label className="cf-field">
          <span className="cf-field__label">Temperature</span>
          <input className="cf-input" type="number" min={0} max={2} step={0.1}
            placeholder="0.8"
            value={draft.temperature ?? ''} onChange={setNum('temperature')} />
        </label>
        <p className="cf-field__hint">
          Sampling temperature (0–2). Lower is more deterministic. Leave blank for 0.8 (0.2 in Python modes).
        </p>

        <label className="cf-field">
          <span className="cf-field__label">Description</span>
          <input className="cf-input" value={draft.description ?? ''} onChange={set('description')}
            placeholder="A short note on what this agent does" />
        </label>

        <PromptField id="cf-agent-prompt" value={draft.role} onChange={set('role')} />

        <fieldset className="cf-field cf-backends">
          <legend className="cf-field__label">Inference Backend</legend>
          <div className="cf-backends__row">
            {BACKENDS.map((b) => (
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
          {mismatchText && <p className="cf-field__hint cf-modal__error" role="alert">{mismatchText}</p>}
          {!mismatchText && planError && (
            <p className="cf-field__hint cf-backends__note" role="status">Cannot check backend/model: {planError}</p>)}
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
