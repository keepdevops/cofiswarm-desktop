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
  agentOverrides = {}, stripPorts = false,
  setStatus, setStatusMsg, setLogTail, setAgentStatuses,
  pollRef, deployingRef, stopPolling, onDeployed,
}) {
  if (riskEstimate.blockedGroups.length > 0) {
    const blocked = riskEstimate.blockedGroups
      .map(g => `${g.modelLabel} (ctx ${g.rawCtx})`).join(', ');
    const overLimit = riskEstimate.totalRamGb > riskEstimate.blockGb;
    const reason = overLimit
      ? `projected memory ~${riskEstimate.totalRamGb.toFixed(1)} GB is over the ${riskEstimate.blockGb.toFixed(1)} GB safety limit`
      : 'projected memory is too high for these model groups';
    setStatus('error');
    setStatusMsg(`Launch blocked: ${reason}. Groups: ${blocked}. Use Auto-tune, lower Context, or remove agents.`);
    return { ok: false, error: new Error('Launch blocked: projected OOM risk too high.') };
  }
  if (riskEstimate.liveRamHigh && riskEstimate.band.id !== 'high') {
    // Quote the threshold this host was actually judged against, not the
    // fallback constant — liveRamHigh is already derived from the live total.
    const warnGb = (riskEstimate.warnGb ?? RAM_WARN_GB).toFixed(1);
    const ok = window.confirm(`Live host RAM is already ${riskEstimate.liveUsedGb?.toFixed(1)} GB — above the ${warnGb} GB warn threshold. Adding KV cache will increase pressure. Continue?`);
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
      // Per-agent edits made in the wizard win over the role and catalogue defaults.
      const agent = backend
        ? { ...r, model, backend, ...(agentOverrides[r.name] || {}) }
        : { ...r, model, ...(agentOverrides[r.name] || {}) };
      // A role's `port`/`server_group` pin it to a server provisioned for its
      // ORIGINAL model. Drop those pins so the proxy re-groups the agent by
      // (backend, model) when either:
      //  - stripPorts: the wizard launch packs every model onto ONE server
      //    (avoids the same model being loaded twice across pinned ports), or
      //  - the model/backend changed, which would otherwise force a different
      //    model onto the same fixed port ("Port N assigned to incompatible
      //    servers").
      //  Exception: server-only agents (swarm:false, e.g. OpenHands) keep their
      //  pin — an external tool addresses them by that fixed port.
      const backendChanged = agent.backend && agent.backend !== (r.backend || r.engine);
      const serverOnly = r.swarm === false;
      if (!serverOnly && (stripPorts || model !== r.model || backendChanged)) {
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
    return { ok: true, data, agents };
  } catch (e) {
    stopPolling();
    setStatus('error');
    setStatusMsg(e.message);
    setAgentStatuses(new Map());
    const ports = (e.failedPorts && e.failedPorts.length > 0) ? e.failedPorts : layout.map(s => s.port);
    if (ports.length > 0) {
      fetchLogs(ports).then(({ logs }) => setLogTail(logs)).catch((err) => {
        console.error('deploy: fetching the failed servers\' logs failed:', err);
        setLogTail([]);
      });
    }
    // Return the error rather than throwing: several callers fire-and-forget
    // deploy() with no catch. Callers that care (useCoordinatorWiring) inspect
    // result.ok / result.error.
    return { ok: false, error: e };
  } finally {
    if (deployingRef) deployingRef.current = false;
  }
}
