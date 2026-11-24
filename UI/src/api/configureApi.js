import { invalidateModelsCache, coalesce } from './base';
import { send } from './httpClient';
import { isConfigurePlan, isProblemList, isConfigureBudget, isAutotunePlan } from './apiTypes';

/** Timeout for configure (server waits up to 240s; allow a bit more for slow responses) */
const CONFIGURE_TIMEOUT_MS = 270000;

export async function configureSwarm(agents) {
  if (!Array.isArray(agents) || agents.length === 0) {
    throw new Error('No agents selected — pick at least one agent and assign it a model.');
  }
  for (const a of agents) {
    if (!a.name) throw new Error(`Agent is missing a name: ${JSON.stringify(a)}`);
    if (!a.model) throw new Error(`Agent "${a.name}" has no model selected.`);
  }
  // Coalesce concurrent configures app-wide (App + CONFIGURE + panels) so a
  // double-click or a second surface can never fire two /api/configure POSTs —
  // the racing respawn is the coordinator-wedge cause. The backend gate returns
  // 409 as a second line of defense; this avoids even sending the second call.
  return coalesce('configure', () => doConfigure(agents));
}

/** Save the launched agents to the source config, so they survive a restart. */
export async function saveRoster(agents) {
  const response = await send(`/roster`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agents }),
  });
  if (!response.ok) {
    const err = await response.json().catch((parseErr) => {
      console.error('[saveRoster] error body was not JSON:', parseErr);
      return {};
    });
    throw new Error(err.error || `HTTP ${response.status}`);
  }
  return response.json();
}

async function doConfigure(agents) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CONFIGURE_TIMEOUT_MS);
  try {
    const response = await send(`/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agents }),
      signal: controller.signal,
    });
    if (response.status === 409) {
      const ex = new Error('A configure is already in progress — please wait for it to finish.');
      ex.code = 'CONFIGURE_IN_PROGRESS';
      console.error('[configureSwarm] rejected: configure already in progress');
      throw ex;
    }
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      const msg = err.error || `Configure failed: ${response.status}`;
      const ex = new Error(msg);
      if (err.failedPorts?.length) ex.failedPorts = err.failedPorts;
      console.error('[configureSwarm] server error:', msg);
      throw ex;
    }
    const data = await response.json();
    invalidateModelsCache();
    return data;
  } catch (e) {
    if (e.name === 'AbortError') {
      throw new Error('Launch timed out (4.5 min). Check logs in CONFIGURE or project logs/ and try again.');
    }
    if (e instanceof TypeError && e.message.toLowerCase().includes('fetch')) {
      console.error('[configureSwarm] network error — coordinator unreachable:', e);
      throw new Error('Cannot reach the coordinator — is it running?');
    }
    console.error('[configureSwarm] failed:', e);
    throw e;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Dry run of configureSwarm: the servers the proxy WOULD deploy for `agents`
 * (POST /api/configure/plan). Same grouping, port choice and memory budget as a
 * real launch; nothing is spawned, stopped or written. The UI uses it for every
 * port it shows or polls, instead of predicting ports itself.
 * Throws with the proxy's own message for a roster it would reject (400/422).
 * @param {Array<Object>} agents  the exact list configureSwarm will send
 * @returns {Promise<import('./apiTypes').ConfigurePlan>}
 */
export async function planConfigure(agents) {
  if (!Array.isArray(agents) || agents.length === 0) {
    throw new Error('No agents to plan — pick at least one agent and assign it a model.');
  }
  let response;
  try {
    response = await send('/configure/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agents }),
    });
  } catch (e) {
    console.error('[configureApi] plan request failed — is the proxy running?', e);
    const offline = new Error('Cannot reach the proxy to plan the launch — is it running?');
    offline.offline = true; // no answer at all, as opposed to a refusal
    throw offline;
  }
  if (!response.ok) {
    const err = await response.json().catch((parseErr) => {
      console.error('[configureApi] plan error body was not JSON:', parseErr);
      return {};
    });
    const msg = err.error || `Planning the launch failed: HTTP ${response.status}`;
    console.error('[configureApi] plan rejected:', msg);
    const ex = new Error(msg);
    ex.status = response.status; // 422 + a budget is a memory refusal, 400 a roster it could not build
    // The proxy judges backend/model before it builds, so a refusal still
    // carries the verdict (when it is well-formed).
    if (isProblemList(err.problems)) ex.problems = err.problems;
    // The memory 422 still says how much it needed.
    if (err.budget !== undefined) {
      if (isConfigureBudget(err.budget)) ex.budget = err.budget;
      else console.error('[configureApi] plan refusal has a malformed budget:', err.budget);
    }
    throw ex;
  }
  const plan = await response.json();
  if (!isConfigurePlan(plan)) {
    console.error('[configureApi] plan has an unexpected shape:', plan);
    throw new Error('Planning the launch failed: unexpected answer from the proxy');
  }
  const out = { ...plan };
  if (plan.problems === undefined) {
    console.warn('[configureApi] proxy too old to judge backend/model: plan has no problems field');
    out.problems = [];
  }
  if (plan.budget === undefined) {
    console.warn('[configureApi] proxy too old to report a memory budget: plan has no budget field');
  } else if (!isConfigureBudget(plan.budget)) {
    console.error('[configureApi] plan has a malformed budget:', plan.budget);
    delete out.budget;
  }
  return out;
}

/**
 * POST /api/configure/autotune — the proxy's context/model proposal for `agents`.
 * `mode` is "fit" (land in the low band) or "fill" (give agents with no context
 * a window that stays in the low band).
 */
export async function autotuneRoster(agents, mode = 'fit') {
  if (!Array.isArray(agents) || agents.length === 0) {
    throw new Error('No agents to auto-tune.');
  }
  if (mode !== 'fit' && mode !== 'fill') {
    throw new Error('Auto-tune mode must be fit or fill.');
  }
  let response;
  try {
    response = await send('/configure/autotune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agents, mode }),
    });
  } catch (e) {
    console.error('[configureApi] autotune request failed — is the proxy running?', e);
    const offline = new Error('Cannot reach the proxy to auto-tune — is it running?');
    offline.offline = true;
    throw offline;
  }
  if (!response.ok) {
    const err = await response.json().catch((parseErr) => {
      console.error('[configureApi] autotune error body was not JSON:', parseErr);
      return {};
    });
    const msg = err.error || `Auto-tune failed: HTTP ${response.status}`;
    console.error('[configureApi] autotune rejected:', msg);
    throw new Error(msg);
  }
  const body = await response.json();
  if (!isAutotunePlan(body)) {
    console.error('[configureApi] autotune has an unexpected shape:', body);
    throw new Error('Auto-tune failed: unexpected answer from the proxy');
  }
  return body;
}

/** Poll per-port launch progress while a configure is running. */
export async function fetchConfigureStatus() {
  try {
    const res = await send(`/configure/status`);
    if (!res.ok) {
      console.error(`[configure/status] unexpected status ${res.status}`);
      return null;
    }
    return res.json();
  } catch (e) {
    console.error('[configure/status] fetch failed:', e);
    return null;
  }
}

/**
 * Coordinator readiness. Proxies the coordinator's /api/health + /api/agents,
 * so `online:true` means the (possibly just-respawned) coordinator is actually
 * answering — not merely the proxy. Used to gate the mode-set after a configure.
 */
export async function fetchSwarmStatus() {
  try {
    const res = await send(`/swarm/status`);
    if (!res.ok) return { online: false, agents: 0 };
    return res.json();
  } catch (e) {
    console.error('[swarm/status] fetch failed:', e);
    return { online: false, agents: 0 };
  }
}

export async function fetchLogs(ports) {
  if (!ports?.length) return { logs: [] };
  try {
    const q = ports.join(',');
    const response = await send(`/logs?ports=${encodeURIComponent(q)}`);
    if (!response.ok) throw new Error(`Failed to fetch logs: ${response.status}`);
    return response.json();
  } catch (e) {
    console.error('[configureApi] fetchLogs failed:', e);
    throw e;
  }
}

/**
 * Hard-stop the running swarm: the proxy reaps every inference server
 * (llama/mlx/vllm/docker) and kills the coordinator by port, leaving the proxy +
 * UI up. Unconditional and safe to call at any time (idempotent — a no-op when
 * nothing is running). Backend route: POST /api/shutdown-swarm.
 */
export async function shutdownSwarm() {
  try {
    const res = await send(`/shutdown-swarm`, { method: 'POST' });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || `Shutdown failed: ${res.status}`);
    }
    invalidateModelsCache();
    // A 2xx means the reap ran. Don't let an empty or non-JSON body turn a
    // successful shutdown into a thrown "failure" the caller has to recover
    // from — log it and return an empty result instead.
    return await res.json().catch((e) => {
      console.error('[configureApi] shutdownSwarm: 2xx with unparseable body:', e);
      return {};
    });
  } catch (e) {
    console.error('[configureApi] shutdownSwarm failed:', e);
    throw e;
  }
}
