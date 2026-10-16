import { computeRiskEstimate, RAM_WARN_RATIO } from '../../components/SwarmConfig.risk';

// A FIXED memory map, shaped like get_host_memory_snapshot() (memory_utils.py).
// This used to shell out for the LIVE host snapshot, so the auto-tune tests
// sized against whatever the machine held at that moment: with the swarm
// resident (used_gb ~33 of 36) 13 of useAutotune's 17 tests failed, idle they
// all passed, and the full suite flickered between the two. The roster
// helpers below scale from this map, so the tests still exercise the real
// estimator; they just no longer depend on what else is running.
const HOST_MEMORY_MAP = Object.freeze({
  ok: true, source: 'host', total_gb: 32, used_gb: 8, free_gb: 24,
});

export function readHostMemoryMap() {
  return { ...HOST_MEMORY_MAP };
}

export function projectRoster(agents, models, hostMemory) {
  const roles = agents.map((a) => ({
    name: a.name, model: a.model, engine: a.backend, context: a.context, ctx_cap: a.ctx_cap,
  }));
  const selected = new Set(agents.map((a) => a.name));
  const roleModels = Object.fromEntries(agents.filter((a) => a.model).map((a) => [a.name, a.model]));
  return computeRiskEstimate(roles, selected, roleModels, models, hostMemory, null, []);
}

const SCAN = { path: '/scan/gemma-2b.gguf', name: 'gemma-2b', backend: 'llama', size_bytes: 1e9 };

export function fittingRoster() {
  return {
    models: [{ ...SCAN }],
    agents: [{
      id: 'n0', name: 'a0', model: SCAN.path, backend: 'llama', context: 2048, role: 'do work', x: 0, y: 0,
    }],
  };
}

function overTarget(est) {
  return est.totalRamGb > est.ramTotalGb * RAM_WARN_RATIO;
}

/** Raise context, then add scan-sized groups, until the estimator is over this map. */
export function growUntilOver(hostMemory) {
  const fit = fittingRoster();
  const models = fit.models.map((m) => ({ ...m }));
  let agents = fit.agents.map((a) => ({ ...a }));
  for (const context of [4096, 8192, 16384, 32768, 65536]) {
    agents = agents.map((a) => ({ ...a, context }));
    const est = projectRoster(agents, models, hostMemory);
    if (overTarget(est)) return { agents, models, est };
  }
  const base = models[0];
  for (let i = 1; i < 48; i += 1) {
    const modelPath = `${base.path}#${i}`;
    models.push({ ...base, path: modelPath, name: `${base.name}-${i}` });
    agents.push({
      id: `n${i}`, name: `a${i}`, model: modelPath, backend: 'llama',
      context: agents[0].context, role: 'do work', x: i * 40, y: 0,
    });
    const est = projectRoster(agents, models, hostMemory);
    if (overTarget(est)) return { agents, models, est };
  }
  const last = projectRoster(agents, models, hostMemory);
  throw new Error(
    `roster stayed alreadyUnder after scaling from the memory map `
    + `(total_gb=${hostMemory.total_gb} used_gb=${hostMemory.used_gb} `
    + `projected=${last.totalRamGb} target=${last.warnGb})`,
  );
}

export function explainPlan(plan, map) {
  return [
    `alreadyUnder=${plan?.alreadyUnder}`,
    `reason=${plan?.reason || '(missing)'}`,
    `feasible=${plan?.feasible}`,
    `tuned=${Object.keys(plan?.tuned || {}).length}`,
    `beforeGb=${plan?.beforeGb}`,
    `targetGb=${plan?.targetGb}`,
    `map total_gb=${map?.total_gb} used_gb=${map?.used_gb}`,
  ].join(' ');
}
