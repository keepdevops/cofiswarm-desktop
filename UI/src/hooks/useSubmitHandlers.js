import { useCallback } from 'react';
import { splitIntoChunks } from '../api/client';
import { PYTHON_ORCHESTRATE_MODES } from '../utils/modeManifest';
import { submitMemoryNote } from '../utils/memoryPressure';
import { reloadHistoryUntil } from './reloadHistoryUntil';

export function useSubmitHandlers({
  submit, loadHistory, currentSession, activeMode, useRag = false,
  activeAgents,
  modeWarnings = [],
  kvReadings = [],
  agentHealthByName = {},
  onModeWarning, onMemoryPressureWarning,
}) {
  const handleSubmit = useCallback(async (prompt, temperature, opts = {}) => {
    if (!opts.qualityPass && !opts.followup && !opts.skipMemoryWarn) {
      const note = submitMemoryNote({ budget: opts.budget, kvReadings });
      if (note) onMemoryPressureWarning?.({ warnings: [note] });
    }
    if (PYTHON_ORCHESTRATE_MODES.has(activeMode) && !opts.followup && !opts.qualityPass) {
      let orchestrateParams = opts.modeParams || {};
      if (activeMode === 'map_reduce') {
        orchestrateParams = { chunks: splitIntoChunks(prompt, opts.chunkCount || 3) };
      }
      try {
        await submit(prompt, temperature, { orchestrateMode: activeMode, orchestrateParams, useRag: opts.useRag ?? useRag, useLessons: opts.useLessons, ragTopK: opts.ragTopK, ragMinScore: opts.ragMinScore, ragSources: opts.ragSources, saveToRag: opts.saveToRag });
        loadHistory();
      } catch (err) {
        console.error(`[useSubmitHandlers] ${activeMode} failed:`, err);
      }
      return;
    }

    if (!opts.qualityPass && !opts.followup && Object.keys(agentHealthByName).length > 0) {
      const tripped = activeAgents
        .filter(a => agentHealthByName[a.name]?.tripped)
        .map(a => `${a.name}: circuit breaker open`);
      if (tripped.length > 0) onModeWarning?.(tripped);
    }
    if (modeWarnings.length > 0 && !opts.qualityPass && !opts.followup) onModeWarning?.(modeWarnings);

    try {
      const autoOpts = { ...opts };
      if (currentSession?.sessionId && !opts.followup && !opts.qualityPass) {
        const hasFinal = ['pipeline', 'cascade'].includes(activeMode);
        autoOpts.followup = true;
        autoOpts.contextPolicy = autoOpts.contextPolicy || {
          include: hasFinal ? ['original_prompt', 'final'] : ['original_prompt'],
          // Sized for --ctx-size 2048 on M3 Max; was 20000 (exceeded server window)
          max_context_chars: 5000,
        };
      }
      const kvPressure = kvReadings.length > 0
        ? Math.max(...kvReadings.filter(r => r.ok && Number.isFinite(r.usage)).map(r => r.usage), 0)
        : 0;
      const since = Date.now();
      const result = await submit(prompt, temperature, { useRag, kvPressure, ...autoOpts });
      if (activeMode === 'cascade' && result?.final === null && !opts.followup) {
        onModeWarning?.(['cascade ran without synthesis — synthesizer may not be deployed']);
      }
      if (result === null) {
        // Stopped: the coordinator saves the run only once its agents wind down.
        reloadHistoryUntil(loadHistory, { prompt, since })
          .catch((err) => console.error('[useSubmitHandlers] reloading History after a stop failed:', err));
      } else {
        loadHistory();
      }
    } catch (err) {
      console.error('Submission failed:', err);
    }
  }, [submit, loadHistory, currentSession, activeMode, useRag, kvReadings, modeWarnings, agentHealthByName, activeAgents, onModeWarning, onMemoryPressureWarning]);

  return { handleSubmit };
}
