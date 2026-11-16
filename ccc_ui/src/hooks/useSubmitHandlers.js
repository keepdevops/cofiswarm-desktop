import { useCallback } from 'react';
import { splitIntoChunks } from '../api/orchestrateApi';
import { getModeManifestEntry, PYTHON_ORCHESTRATE_MODES } from '../utils/modeManifest';
import { reloadHistoryUntil } from './reloadHistoryUntil';

export function useSubmitHandlers({
  submit, loadHistory, currentSession, activeMode, useRag = false,
  activeAgents,
  modeWarnings = [], memoryPressure = null, hostMemory = null,
  kvReadings = [],
  agentHealthByName = {},
  onModeWarning, onMemoryPressureWarning,
}) {
  const handleSubmit = useCallback(async (prompt, temperature, opts = {}) => {
    if (PYTHON_ORCHESTRATE_MODES.has(activeMode) && !opts.followup && !opts.qualityPass) {
      let orchestrateParams = opts.modeParams || {};
      if (activeMode === 'map_reduce') {
        orchestrateParams = { chunks: splitIntoChunks(prompt, opts.chunkCount || 3) };
      }
      const entry = getModeManifestEntry(activeMode);
      const freeGb = hostMemory?.ok && Number.isFinite(hostMemory.free_gb) ? hostMemory.free_gb : null;
      if (freeGb !== null && freeGb < (entry?.memoryWeight ?? 2) * 4) {
        onMemoryPressureWarning?.({
          warnings: [`${activeMode}: only ${freeGb.toFixed(1)} GB free — elevated pressure during multi-agent run`],
        });
      }
      try {
        await submit(prompt, temperature, { orchestrateMode: activeMode, orchestrateParams, useRag, ragTopK: opts.ragTopK, ragMinScore: opts.ragMinScore, ragSources: opts.ragSources, saveToRag: opts.saveToRag });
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
    if (memoryPressure?.shouldWarnOnSubmit && !opts.qualityPass && !opts.followup && !opts.skipMemoryWarn) {
      onMemoryPressureWarning?.(memoryPressure);
    }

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
  }, [submit, loadHistory, currentSession, activeMode, useRag, kvReadings, hostMemory, modeWarnings, memoryPressure, agentHealthByName, activeAgents, onModeWarning, onMemoryPressureWarning]);

  return { handleSubmit };
}
