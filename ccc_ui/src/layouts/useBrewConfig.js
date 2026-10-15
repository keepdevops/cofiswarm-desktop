import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  fetchSwarmConfig, fetchModels, fetchAgents, invalidateModelsCache,
} from '../api/swarmApi';
import { computeLayout } from '../components/SwarmConfig.layoutHelpers';
import { computeRiskEstimate } from '../components/SwarmConfig.risk';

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

/** Catalogue loader: live roles, models, and the layout/risk derived from them. */
export function useBrewConfig({ activeAgents, hostMemory, activeMode }) {
  const [roles, setRoles]               = useState([]);
  const [models, setModels]             = useState([]);
  const [selected, setSelected]         = useState(new Set());
  const [roleModels, setRoleModels]     = useState({});
  const [engine, setEngine]             = useState('llama');
  const [loadRetries, setLoadRetries]   = useState(0);

  // `loadRetries` is a LOAD EPOCH, not just a retry counter: bumping it is the
  // only thing that re-runs the fetch effect below, so both the bounded
  // auto-retry and the explicit reloadConfig() path drive it.
  //
  // Bounded auto-retry: the proxy may still be warming up when the UI mounts
  // (brewctl up races the UI ahead of /api/swarm-config). Re-fetch a few times
  // with backoff, then log and stop.
  const AUTO_RETRY_MAX = 5;
  const autoAttemptRef = useRef(0);
  // Throttle window for foreground refreshes, so alt-tabbing repeatedly doesn't
  // re-run the proxy's filesystem model scan on every focus event.
  const RELOAD_MIN_MS = 10000;
  const lastLoadAtRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    lastLoadAtRef.current = Date.now();
    const activeAgentsPromise = fetchAgents().catch(e => {
      console.error('useBrewConfig fetchAgents failed:', e);
      return [];
    });
    Promise.all([fetchSwarmConfig(), fetchModels(), activeAgentsPromise])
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
        setModels(prev => (sameModelSet(prev, modelList) ? prev : modelList));
        setSelected(new Set(liveAgents.map(a => a.name)));
        const running = liveAgents[0];
        setEngine(running ? (running.engine || running.backend || 'llama') : 'llama');
        const preselected = {};
        liveAgents.forEach(a => { if (a.model) preselected[a.name] = a.model; });
        setRoleModels(preselected);
        autoAttemptRef.current = 0;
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

  return {
    roles, setRoles, models, selected, setSelected, roleModels, setRoleModels,
    engine, loadRetries, setLoadRetries, invalidateModelsCache,
    reloadConfig,
    riskEstimate, serverLayout,
  };
}
