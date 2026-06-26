import React from 'react';
import RagControlsPanel from './RagControlsPanel';
import RagFilePicker from './RagFilePicker';
import Button from './Button';
import ModeParamControls from './ModeParamControls';
import PromptInputActions from './PromptInputActions';
import PreflightBadge from './PreflightBadge';
import QualityPassSelector from './QualityPassSelector';
import { usePromptInput } from './usePromptInput';
import { usePromptPreflight } from '../hooks/usePromptPreflight';

function PromptInput({
  onSubmit,
  loading = false,
  disabled = false,
  budgetExhausted = false,
  externalPrompt,
  externalTemperature,
  onPromptConsumed,
  canContinue = false,
  onQualityPass,
  qualityPassTarget = null,
  onQualityPassTargetChange,
  useRag = false,
  onUseRagChange,
  activeAgents = [],
  backend = 'llama',
  onBackendChange,
  activeMode,
  submitLabel = 'BROADCAST',
  submitLoadingLabel = 'BROADCASTING...',
  qualityPassLabel = 'QUALITY PASS',
}) {
  const {
    ragHealth, prompt, setPrompt, temperature, setTemperature,
    ragTopK, setRagTopK, ragMinScore, setRagMinScore,
    selectedRagAgents, setSelectedRagAgents, saveToRag, setSaveToRag,
    textareaRef, modeParamFields, handleSubmit, handleKeyDown,
    showRagPicker, setShowRagPicker, insertRagRef,
  } = usePromptInput({ onSubmit, loading, disabled, externalPrompt, externalTemperature, onPromptConsumed, activeAgents, activeMode, useRag });

  // Pre-flight: scan the prompt against the active swarm before Send so the
  // user sees token cost / context-overflow warnings without dispatching.
  // Paused while a run is in flight to avoid noise on a locked input.
  const { preflight, checking: preflightChecking, error: preflightError } =
    usePromptPreflight(prompt, { enabled: !loading && !disabled });

  return (
    <form className="prompt-input" onSubmit={handleSubmit}>
      <div className="prompt-input-row">
        <textarea
          ref={textareaRef}
          className="prompt-textarea"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Enter your prompt... (e.g., 'write fibonacci in python')"
          disabled={loading || disabled}
          rows={3}
        />
      </div>
      <div className="prompt-controls">
        <div className="temperature-control">
          <label htmlFor="temperature">
            Temperature: <span className="temp-value">{temperature.toFixed(2)}</span>
          </label>
          <input
            type="range" id="temperature" min="0.05" max="1.0" step="0.05"
            value={temperature} onChange={(e) => setTemperature(parseFloat(e.target.value))}
            disabled={loading || disabled} className="temperature-slider"
          />
        </div>
        <ModeParamControls
          activeMode={activeMode} activeAgents={activeAgents}
          loading={loading} disabled={disabled} {...modeParamFields}
        />
        <RagControlsPanel
          useRag={useRag} onUseRagChange={onUseRagChange} ragHealth={ragHealth}
          ragTopK={ragTopK} setRagTopK={setRagTopK}
          ragMinScore={ragMinScore} setRagMinScore={setRagMinScore}
          selectedRagAgents={selectedRagAgents} setSelectedRagAgents={setSelectedRagAgents}
          saveToRag={saveToRag} setSaveToRag={setSaveToRag}
          activeAgents={activeAgents} loading={loading} disabled={disabled}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setShowRagPicker(true)}
          disabled={loading || disabled}
          title="Browse files indexed in the RAG database and insert a reference into the prompt"
        >
          RAG DOC
        </Button>
        {showRagPicker && (
          <RagFilePicker onSelect={insertRagRef} onClose={() => setShowRagPicker(false)} />
        )}
        {budgetExhausted && (
          <span style={{ fontSize: '0.72rem', color: 'var(--color-danger, #ef4444)', alignSelf: 'center' }}
                title="Token budget exhausted — reset to continue">
            Budget exhausted
          </span>
        )}
        <PreflightBadge
          preflight={preflight} checking={preflightChecking} error={preflightError}
        />
        {activeAgents.length > 0 && onQualityPass && (
          <QualityPassSelector
            activeAgents={activeAgents} value={qualityPassTarget}
            onChange={onQualityPassTargetChange} disabled={loading || disabled}
          />
        )}
        <PromptInputActions
          backend={backend} onBackendChange={onBackendChange}
          loading={loading} disabled={disabled || budgetExhausted} prompt={prompt}
          canContinue={canContinue} onQualityPass={onQualityPass} temperature={temperature}
          submitLabel={submitLabel} submitLoadingLabel={submitLoadingLabel} qualityPassLabel={qualityPassLabel}
        />
      </div>
    </form>
  );
}

export default React.memo(PromptInput);
