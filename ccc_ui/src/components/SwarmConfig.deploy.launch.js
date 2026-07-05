import { configureSwarm, fetchLogs, fetchConfigureStatus } from '../api/swarmApi';
import { RAM_WARN_GB } from './SwarmConfig.risk';

export function buildPortAgentMap(layout) {
  const map = new Map();
  for (const server of layout) map.set(server.port, server.agents || []);
  return map;
}

export function startPollingPorts(portAgentMap, pollRef, setAgentStatuses, stopPolling) {
  const initial = new Map();
  for (const names of portAgentMap.values())
    for (const name of names) initial.set(name, 'pending');
  setAgentStatuses(initial);

  pollRef.current = setInterval(async () => {
    try {
      const data = await fetchConfigureStatus();
      if (!data) return;
      setAgentStatuses(prev => {
        const next = new Map(prev);
        for (const [portStr, state] of Object.entries(data.ports)) {
          const port = Number(portStr);
          const names = portAgentMap.get(port) || [];
          for (const name of names) next.set(name, state);
        }
        return next;
      });
      if (!data.active) stopPolling();
    } catch (err) {
      console.error('[useDeploy] status poll failed:', err);
    }
  }, 2000);
}

export async function runDeploy({
  roles, selected, roleModels, models, engine, riskEstimate, layout,
  setStatus, setStatusMsg, setLogTail, setAgentStatuses,
  pollRef, deployingRef, stopPolling, onDeployed,
}) {
  if (riskEstimate.blockedGroups.length > 0) {
    const blocked = riskEstimate.blockedGroups
      .map(g => `${g.modelLabel} (ctx ${g.effectiveCtx})`).join(', ');
    setStatus('error');
    setStatusMsg(`Launch blocked: projected OOM risk is too high for ${blocked}. Reduce heavy groups, lower context, or switch to SAFE profile.`);
    return { ok: false, error: new Error('Launch blocked: projected OOM risk too high.') };
  }
  if (riskEstimate.liveRamHigh && riskEstimate.band.id !== 'high') {
    const ok = window.confirm(`Live host RAM is already ${riskEstimate.liveUsedGb?.toFixed(1)} GB — above the ${RAM_WARN_GB} GB warn threshold. Adding KV cache will increase pressure. Continue?`);
    if (!ok) return { ok: false, cancelled: true };
  }
  if (riskEstimate.band.id === 'high') {
    const ok = window.confirm(`Projected OOM risk is HIGH (~${riskEstimate.totalRamGb.toFixed(1)} GB). Continue anyway?`);
    if (!ok) return { ok: false, cancelled: true };
  }

  const agents = roles
    .filter(r => selected.has(r.name))
    .map(r => {
      const model = roleModels[r.name];
      if (!model) return null;
      const modelMeta = models.find(m => m.path === model);
      const backend = modelMeta?.backend || r.backend || r.engine;
      const agent = backend ? { ...r, model, backend } : { ...r, model };
      // A role's `port`/`server_group` pin it to a server provisioned for its
      // ORIGINAL model. If the wizard changed the model or backend, that pin
      // would force a different model onto the same fixed port and the proxy
      // rejects it ("Port N is assigned to incompatible servers"). Drop the
      // pins so it re-groups onto a fresh port keyed by the new model/backend.
      const backendChanged = backend && backend !== (r.backend || r.engine);
      if (model !== r.model || backendChanged) {
        delete agent.port;
        delete agent.server_group;
      }
      return agent;
    })
    .filter(Boolean);

  if (agents.length === 0) {
    setStatus('error');
    setStatusMsg('Select a model for at least one agent');
    return { ok: false, error: new Error('Select a model for at least one agent') };
  }

  // Re-entrancy guard: bail if a deploy is already running. Set only after the
  // early validation returns above, so those returns don't leak the guard.
  if (deployingRef?.current) {
    console.error('[runDeploy] ignored — a deploy is already in progress');
    return { ok: false, inFlight: true };
  }
  if (deployingRef) deployingRef.current = true;

  setStatus('deploying');
  const engineLabel = engine === 'mlx' ? 'MLX' : engine === 'vllm' ? 'vLLM' : 'llama-server';
  setStatusMsg(`Starting ${engineLabel} servers... this may take up to 4 minutes on first load`);
  setLogTail(null);

  const portAgentMap = buildPortAgentMap(layout);
  startPollingPorts(portAgentMap, pollRef, setAgentStatuses, stopPolling);

  try {
    const data = await configureSwarm(agents);
    stopPolling();
    setStatus('idle');
    onDeployed?.();
    return { ok: true, data };
  } catch (e) {
    stopPolling();
    setStatus('error');
    setStatusMsg(e.message);
    setAgentStatuses(new Map());
    const ports = (e.failedPorts && e.failedPorts.length > 0) ? e.failedPorts : layout.map(s => s.port);
    if (ports.length > 0) {
      fetchLogs(ports).then(({ logs }) => setLogTail(logs)).catch(() => setLogTail([]));
    }
    // Return the error rather than throwing: several callers fire-and-forget
    // deploy() with no catch. Callers that care (useCoordinatorWiring) inspect
    // result.ok / result.error.
    return { ok: false, error: e };
  } finally {
    if (deployingRef) deployingRef.current = false;
  }
}
