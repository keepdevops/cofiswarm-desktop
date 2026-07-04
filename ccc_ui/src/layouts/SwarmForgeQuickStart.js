import React, { useState, useCallback } from 'react';
import ModeSelector from '../components/ModeSelector';

// Mockup preset names mapped to the app's real profiles (Launch actually works).
const PRESETS = [
  { id: 'balanced', label: 'Coding Swarm',   tag: 'Recommended' },
  { id: 'max',      label: 'Review Pipeline' },
  { id: 'mixed',    label: 'Research Mode' },
  { id: 'custom',   label: 'Custom' },
];

const ENGINES = [['llama', 'LLAMA'], ['mlx', 'MLX'], ['vllm', 'VLLM']];

export default function SwarmForgeQuickStart({
  brewConfig, deploy, status,
  modes, activeMode, onModeChange, warningsByMode,
}) {
  const {
    roles, selected, roleModels, models, engine, serverLayout,
    activeProfile, riskEstimate, canDeploy,
    applyProfile, handleEngineChange, toggleRole,
  } = brewConfig;

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(true);

  const modeDesc = modes?.find(m => m.name === activeMode)?.description;

  const estGb = riskEstimate?.totalRamGb ?? 0;
  const budgetGb = riskEstimate?.ramTotalGb ?? 36;
  const band = riskEstimate?.band || { id: 'low', label: 'LOW' };
  const memPct = Math.min(100, Math.round((estGb / Math.max(budgetGb, 1)) * 100));
  const memNote = band.id === 'low' ? 'Safe for your hardware'
    : band.id === 'medium' ? 'Elevated — watch memory'
    : 'Projected OOM — reduce load';

  const deploying = status === 'deploying';

  const onLaunch = useCallback(() => {
    deploy({ roles, selected, roleModels, models, engine, riskEstimate, layout: serverLayout });
  }, [deploy, roles, selected, roleModels, models, engine, riskEstimate, serverLayout]);

  // Agent Count slider selects the first N roles (deselects the rest).
  const setActiveCount = useCallback((n) => {
    roles.forEach((role, i) => {
      const on = selected.has(role.name);
      if (i < n && !on) toggleRole(role.name);
      if (i >= n && on) toggleRole(role.name);
    });
  }, [roles, selected, toggleRole]);

  return (
    <div className="swf-qs">
      <div className="swf-qs-title">Quick Start</div>

      <button type="button" className="swf-launch-btn"
        onClick={onLaunch} disabled={!canDeploy || deploying}>
        {deploying ? 'Launching…' : 'LAUNCH SWARM'}
      </button>

      <div className="swf-qs-mode">
        <div className="swf-qs-mode-label">Coordinator</div>
        <ModeSelector
          modes={modes} active={activeMode} onChange={onModeChange}
          warningsByMode={warningsByMode} labelPrefix="COORDINATOR" />
        {modeDesc && <p className="swf-qs-mode-desc">{modeDesc}</p>}
      </div>

      <button type="button" className="swf-qs-section-head"
        aria-expanded={presetsOpen} onClick={() => setPresetsOpen(v => !v)}>
        <span>Choose Preset</span>
        <span className={`swf-chevron${presetsOpen ? ' open' : ''}`}>⌃</span>
      </button>
      {presetsOpen && (
        <div className="swf-preset-list">
          {PRESETS.map(p => (
            <button key={p.id} type="button"
              className={`swf-preset${activeProfile === p.id ? ' active' : ''}`}
              onClick={() => applyProfile(p.id)}>
              <span className="swf-preset-label">{p.label}</span>
              {p.tag && <span className="swf-preset-tag">({p.tag})</span>}
            </button>
          ))}
        </div>
      )}

      <div className="swf-mem">
        <div className="swf-mem-head">
          <span className="swf-mem-gb">Memory: {estGb.toFixed(0)} GB</span>
          <span className="swf-mem-note">{memNote}</span>
        </div>
        <div className="swf-mem-track">
          <div className={`swf-mem-fill swf-mem-fill--${band.id}`} style={{ width: `${memPct}%` }} />
        </div>
      </div>

      <div className="swf-qs-divider" />

      <div className="swf-adv-row">
        <span className="swf-adv-label">Advanced settings</span>
        <button type="button" role="switch" aria-checked={showAdvanced}
          className={`swf-toggle${showAdvanced ? ' on' : ''}`}
          onClick={() => setShowAdvanced(v => !v)}>
          <span className="swf-toggle-knob" />
        </button>
      </div>

      {showAdvanced && (
        <div className="swf-adv-body">
          <div className="swf-adv-field">
            <div className="swf-adv-field-label">Simplified Engine</div>
            <div className="swf-engine-seg">
              {ENGINES.map(([id, label]) => (
                <button key={id} type="button"
                  className={`swf-engine-btn${engine === id ? ' active' : ''}`}
                  onClick={() => handleEngineChange(id)}>{label}</button>
              ))}
            </div>
          </div>
          <div className="swf-adv-field">
            <div className="swf-adv-field-label">
              Agent Count <strong>{selected.size}</strong>
            </div>
            <input type="range" className="swf-slider"
              min={1} max={Math.max(roles.length, 1)} value={selected.size}
              onChange={e => setActiveCount(Number(e.target.value))} />
            <div className="swf-slider-scale">
              <span>1</span><span>{Math.max(roles.length, 1)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
