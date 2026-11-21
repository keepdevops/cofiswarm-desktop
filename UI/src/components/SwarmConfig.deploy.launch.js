import { configureSwarm, fetchLogs, fetchConfigureStatus, planConfigure } from '../api/client';

/** port -> agent names, from the proxy's plan (POST /api/configure/plan). */
export function buildPortAgentMap(servers) {
  const map = new Map();
  for (const server of servers) map.set(server.port, server.agents || []);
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
  roles, selected, roleModels, models, engine,
  agentOverrides = {}, stripPorts = false,
  setStatus, setStatusMsg, setLogTail, setAgentStatuses,
  pollRef, deployingRef, stopPolling, onDeployed,
}) {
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
  setStatusMsg('Planning servers…');
  setLogTail(null);

  // The launch gate is the proxy's plan for exactly these agents: the same port
  // grouping and memory budget /api/configure applies, so a roster it would
  // refuse (400/422) stops here with the proxy's reason, and one it fits is
  // never blocked by the UI's own estimate. The plan's real ports also drive
  // per-agent progress and the failure logs.
  let planned;
  let planProblems = [];
  try {
    const plan = await planConfigure(agents);
    planned = plan.servers;
    planProblems = plan.problems || [];
  } catch (e) {
    console.error('[runDeploy] the proxy refused the launch plan:', e);
    setStatus('error');
    setStatusMsg(`Launch blocked: ${e.message}`);
    setAgentStatuses(new Map());
    if (deployingRef) deployingRef.current = false;
    return { ok: false, error: e };
  }

  // A backend that cannot load its model (the proxy's verdict, in `problems`)
  // would 422 at configure; stop before anything is stopped or respawned and
  // hand the problems to the caller, which words them with fix hints.
  if (planProblems.length > 0) {
    const text = planProblems.map((p) => `${p.agent}: ${p.message}`).join('; ');
    console.error('[runDeploy] the proxy reports backend/model problems:', planProblems);
    setStatus('error');
    setStatusMsg(`Launch blocked: ${text}`);
    setAgentStatuses(new Map());
    if (deployingRef) deployingRef.current = false;
    return { ok: false, error: new Error(text), problems: planProblems };
  }

  try {
    const engineLabel = engine === 'mlx' ? 'MLX' : engine === 'vllm' ? 'vLLM' : 'llama-server';
    setStatusMsg(`Starting ${engineLabel} servers... this may take up to 4 minutes on first load`);
    startPollingPorts(buildPortAgentMap(planned), pollRef, setAgentStatuses, stopPolling);

    const data = await configureSwarm(agents);
    stopPolling();
    setStatus('idle');
    onDeployed?.();
    return { ok: true, data, agents };
  } catch (e) {
    console.error('[runDeploy] launch failed:', e);
    stopPolling();
    setStatus('error');
    setStatusMsg(e.message);
    setAgentStatuses(new Map());
    const ports = (e.failedPorts && e.failedPorts.length > 0) ? e.failedPorts : planned.map(s => s.port);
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
