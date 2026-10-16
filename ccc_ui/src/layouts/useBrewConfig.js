import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  fetchSwarmConfig, fetchModels, fetchAgents, invalidateModelsCache,
} from '../api/swarmApi';
import { PROFILE_CUSTOM, PROFILE_SAFE } from '../components/SwarmConfig.helpers';
import { computeLayout } from '../components/SwarmConfig.layoutHelpers';
import { computeRiskEstimate, resolveRamBudget } from '../components/SwarmConfig.risk';
import { useBrewRoleHandlers } from './useBrewRoleHandlers';

const VLLM_PRESTARTED = [
  { port: 8080, model: 'Qwen2.5-14B' },
  { port: 8081, model: 'Llama-3.2-3B' },
  { port: 8082, model: 'DeepSeek-Coder-V2' },
  { port: 8083, model: 'Phi-4-mini' },
];

/**
 * Do two catalogue fetches describe the same set of models? Compared by path +
 * size_bytes so a reload that finds nothing new can keep the PREVIOUS array
 * reference — which matters because that array is a dep of the auto-tune memo
 * and of the sticky plan's signature. A fresh array every refresh would churn
 * the solver and drop the user's applied tune table for no reason.
 */
function sameModelSet(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  const key = (list) => list
    .map((m) => `${m?.path || m?.name || ''}@${m?.size_bytes || 0}`).sort().join(',');
  return key(a) === key(b);
}

function buildConfigLines(layout, selected) {
  const lines = ['swarm: {', `  agents: ${selected.size},`];
  layout.slice(0, 6).forEach(s => {
    const agents = s.agents?.slice(0, 2).join(', ') || '—';
    lines.push(`  :${s.port} ×${s.parallel} [${agents}]`);
    if (s.model) lines.push(`    model: ${s.model.split('/').pop()}`);
  });
  lines.push('}');
  return lines;
}

/** Encapsulates all configure-panel state, effects, and handlers. */
export function useBrewConfig({ online, activeAgents, hostMemory, activeMode }) {
  const [roles, setRoles]               = useState([]);
  const [models, setModels]             = useState([]);
  const [selected, setSelected]         = useState(new Set());
  const [roleModels, setRoleModels]     = useState({});
  const [engine, setEngine]             = useState('llama');
  const [activeProfile, setActiveProfile] = useState(PROFILE_CUSTOM);
  const [profileThresholds, setProfileThresholds] = useState({});
  const [editingAgent, setEditingAgent] = useState(null);
  const [loadError, setLoadError]       = useState('');
  const [configLoaded, setConfigLoaded] = useState(false);
  const [loadRetries, setLoadRetries]   = useState(0);
  const [profileFit, setProfileFit]     = useState(null);

  const hostMemoryRef = useRef(hostMemory);
  useEffect(() => { hostMemoryRef.current = hostMemory; }, [hostMemory]);

  // `loadRetries` is a LOAD EPOCH, not just a retry counter: bumping it is the
  // only thing that re-runs the fetch effect below, so both the bounded
  // auto-retry and the explicit reloadConfig() path drive it.
  //
  // Bounded auto-retry: the proxy may still be warming up when the UI mounts
  // (brewctl up races the UI ahead of /api/swarm-config). Silently re-fetch a
  // few times with backoff before surfacing the manual RETRY screen. Three
  // retries (1 s, 2 s, 4 s) cover a proxy warm-up in ~7 s; five ran to ~23 s,
  // all of it on a loading screen before the error could be shown.
  const AUTO_RETRY_MAX = 3;
  const autoAttemptRef = useRef(0);
  // Throttle window for foreground refreshes, so alt-tabbing repeatedly doesn't
  // re-run the proxy's filesystem model scan on every focus event.
  const RELOAD_MIN_MS = 10000;
  const lastLoadAtRef = useRef(0);

  // A manual edit reverts to the custom profile — drop any auto-fit note.
  useEffect(() => { if (activeProfile === PROFILE_CUSTOM) setProfileFit(null); }, [activeProfile]);

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    setLoadError('');
    lastLoadAtRef.current = Date.now();
    const activeAgentsPromise = fetchAgents().catch(e => {
      console.error('useBrewConfig fetchAgents failed:', e);
      return [];
    });
    // No models when the proxy is down: the roster still loads (from the static
    // swarm-config fallback) with an empty picker, as nothing can launch anyway.
    const modelsPromise = fetchModels().catch(e => {
      console.error('useBrewConfig fetchModels failed:', e);
      return [];
    });
    // Stack down: no roster to show, which is not a load error worth retrying
    // (fetchSwarmConfig has logged it). A proxy that answered with an error
    // still rejects into the retry/error path below.
    const configPromise = fetchSwarmConfig().catch(e => {
      if (e?.code === 'PROXY_UNREACHABLE') return { agents: [] };
      throw e;
    });
    Promise.all([configPromise, modelsPromise, activeAgentsPromise])
      .then(([config, modelList, liveAgents]) => {
        if (cancelled) return;
        // A config without an `agents` array is a real failure mode, not a
        // shape quirk: /api/swarm-config serves whatever swarm-config.json
        // holds, and a stub (model_dir/llama_server only) has no roster. Log
        // it loudly and keep roles an array so the panel degrades to "no
        // agents" instead of crashing every consumer downstream.
        if (!Array.isArray(config.agents)) {
          console.error('useBrewConfig: swarm-config has no agents[] roster; got keys:',
            Object.keys(config || {}));
        }
        setRoles(Array.isArray(config.agents) ? config.agents : []);
        if (config.coordinator?.profiles) setProfileThresholds(config.coordinator.profiles);
        setModels(prev => (sameModelSet(prev, modelList) ? prev : modelList));
        setSelected(new Set(liveAgents.map(a => a.name)));
        const running = liveAgents[0];
        setEngine(running ? (running.engine || running.backend || 'llama') : 'llama');
        const preselected = {};
        liveAgents.forEach(a => { if (a.model) preselected[a.name] = a.model; });
        setRoleModels(preselected);
        const mem = hostMemoryRef.current;
        const liveUsedGb = mem?.ok && Number.isFinite(mem.used_gb) ? mem.used_gb : null;
        // Threshold from this host's own total, not the fallback constant: on a
        // small machine the frozen 28 GB warn line never trips, so a host under
        // real pressure would still default to CUSTOM instead of SAFE.
        const { warnGb } = resolveRamBudget(mem);
        const defaultProfile = liveUsedGb !== null && liveUsedGb > warnGb
          ? PROFILE_SAFE : (liveAgents.length > 0 ? PROFILE_CUSTOM : PROFILE_SAFE);
        setActiveProfile(defaultProfile);
        autoAttemptRef.current = 0;
        setConfigLoaded(true);
      })
      .catch(e => {
        if (cancelled) return;
        if (autoAttemptRef.current < AUTO_RETRY_MAX) {
          const attempt = ++autoAttemptRef.current;
          const delayMs = Math.min(1000 * 2 ** (attempt - 1), 8000);
          console.error(`useBrewConfig load failed (attempt ${attempt}/${AUTO_RETRY_MAX}), retrying in ${delayMs}ms:`, e);
          retryTimer = setTimeout(() => { if (!cancelled) setLoadRetries(r => r + 1); }, delayMs);
        } else {
          console.error('useBrewConfig load failed after auto-retries:', e);
          autoAttemptRef.current = 0;
          setLoadError(e.message || 'Roster load failed');
          setConfigLoaded(true);
        }
      });
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [loadRetries]);

  /**
   * Re-read swarm-config + the model catalogue from the proxy.
   *
   * invalidateModelsCache() alone changes no React state, so the 20 s module
   * cache in api/base.js would clear and nothing would re-fetch — which is why a
   * model added or deleted on disk stayed invisible until a full page reload,
   * and why auto-tune kept offering models that were gone. Bumping the load
   * epoch is what actually re-runs the effect above.
   *
   * `force` bypasses the throttle for an explicit user action (the ↻ Refresh
   * models button); ambient focus refreshes stay throttled.
   */
  const reloadConfig = useCallback((force = false) => {
    const since = Date.now() - lastLoadAtRef.current;
    if (!force && since < RELOAD_MIN_MS) {
      console.debug(`useBrewConfig: reload skipped (${since}ms since last load)`);
      return false;
    }
    invalidateModelsCache();
    setLoadRetries(n => n + 1);
    return true;
  }, []);

  // Foreground refresh. The reported workflow is exactly this: alt-tab to a
  // terminal, remove or add a .gguf, alt-tab back — so returning focus is the
  // natural moment to re-scan. visibilitychange covers tab switches, which do
  // not always fire `focus`.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onFocus = () => reloadConfig();
    const onVisible = () => {
      if (document.visibilityState === 'visible') reloadConfig();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadConfig]);

  const engineModels = useMemo(() => models.filter(m => m.backend === engine), [models, engine]);

  const handlers = useBrewRoleHandlers({
    roles, models, engine, engineModels, profileThresholds,
    hostMemory, activeMode, activeAgents, onProfileFit: setProfileFit,
    setEngine, setRoles, setSelected, setRoleModels, setActiveProfile,
  });

  const riskEstimate = useMemo(
    () => computeRiskEstimate(roles, selected, roleModels, models, hostMemory, activeMode, activeAgents),
    [roles, selected, roleModels, models, hostMemory, activeMode, activeAgents],
  );

  let serverLayout = useMemo(
    () => computeLayout(roles, selected, roleModels, models),
    [roles, selected, roleModels, models],
  );
  if (engine === 'vllm') {
    serverLayout = VLLM_PRESTARTED.map(({ port, model }) =>
      serverLayout.find(s => s.port === port) || { port, model, agents: [], parallel: 0, engine: 'vllm' }
    );
  }

  const canDeploy  = selected.size > 0 && Array.from(selected).some(n => roleModels[n]);
  const agentCount = selected.size;
  const rosterPct  = Math.min(100, (agentCount / Math.max(roles.length, 1)) * 100);
  const configLines = useMemo(() => buildConfigLines(serverLayout, selected), [serverLayout, selected]);

  return {
    roles, setRoles, models, selected, setSelected, roleModels, setRoleModels,
    engine, activeProfile, profileThresholds, editingAgent, setEditingAgent,
    loadError, setLoadError, configLoaded, loadRetries, setLoadRetries, invalidateModelsCache,
    reloadConfig,
    engineModels, riskEstimate, serverLayout, profileFit,
    canDeploy, agentCount, rosterPct, configLines,
    ...handlers,
  };
}
