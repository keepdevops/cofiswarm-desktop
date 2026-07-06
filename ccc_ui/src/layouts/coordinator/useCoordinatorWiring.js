import { useCallback } from 'react';
import { PATTERN_TO_MODE } from './coordinatorData';
import { fetchSwarmStatus } from '../../api/configureApi';

/**
 * Poll coordinator readiness before setting the mode. /api/configure returns 200
 * even when the freshly-respawned coordinator isn't up yet (it only polls health
 * ~8s then warns), so onModeChange used to race the respawn and silently revert
 * non-router patterns to the router default. Returns true once online, or false
 * on timeout (caller then sets the mode best-effort).
 */
async function waitForCoordinator(timeoutMs = 15000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await fetchSwarmStatus();
    if (s.online) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

/**
 * Bridges the wizard to the live coordinator API. Given the app-wide
 * onModeChange + the useBrewConfig/useDeploy primitives, `launch(patternId,
 * wizardAgents)` sets the coordinator mode that matches the chosen pattern and
 * configures/launches the swarm with the roles the user kept (matched to real
 * role definitions by name, with the models chosen in the wizard).
 *
 * Returns { deployed, error }: `deployed` is true when a real configure
 * succeeded; `error` is set when an attempted deploy failed (caller stays on the
 * Configure step and surfaces it). The demo/offline path (no roles matched)
 * returns { deployed:false, error:null } so the caller can still advance.
 */
export function useCoordinatorWiring({ brewConfig, deploy, onModeChange, riskEstimate: riskOverride }) {
  const { roles, roleModels, models, engine, serverLayout } = brewConfig;
  // Prefer the caller's risk estimate (computed from the edited wizard roster) so
  // per-agent Context/ctx_cap edits gate the launch; fall back to brewConfig's.
  const riskEstimate = riskOverride || brewConfig.riskEstimate;

  const launch = useCallback(async (patternId, wizardAgents) => {
    const mode = PATTERN_TO_MODE[patternId] || 'cascade';

    // Deploy FIRST. /api/configure respawns the coordinator, which boots at its
    // default mode (router) — so any mode set before deploy is silently wiped,
    // and every non-router pattern would run as router. Set the mode afterwards,
    // once the freshly-spawned coordinator is up.
    let deployed = false;
    let deployAttempted = false;
    let deployError = null;
    if (Array.isArray(roles) && roles.length > 0) {
      const roleNames = new Set(roles.map((r) => r.name));
      const kept = wizardAgents.filter((a) => roleNames.has(a.name));
      if (kept.length > 0) {
        deployAttempted = true;
        const selected = new Set(kept.map((a) => a.name));
        const mergedModels = { ...roleModels };
        kept.forEach((a) => { if (a.model) mergedModels[a.name] = a.model; });
        // Per-agent KV overrides edited in the wizard (Context / ctx_cap). Applied
        // over the role defaults in runDeploy so the spawned server uses them.
        const agentOverrides = {};
        kept.forEach((a) => {
          const o = {};
          if (Number(a.context) > 0) o.context = Number(a.context);
          if (Number(a.ctx_cap) > 0) o.ctx_cap = Number(a.ctx_cap);
          if (Object.keys(o).length) agentOverrides[a.name] = o;
        });
        const result = await deploy({
          roles, selected, roleModels: mergedModels, agentOverrides,
          // Wizard launch: strip swarm-config port pins so the proxy packs every
          // model onto a single server (no duplicate loads across pinned ports).
          stripPorts: true,
          models, engine, riskEstimate, layout: serverLayout,
        });
        if (result?.ok) {
          deployed = true;
        } else {
          deployError = result?.error || null;
          if (deployError) console.error('Coordinator: deploy failed:', deployError);
        }
      }
    }

    // If a real deploy was attempted and failed, stop here — don't set the mode
    // against a coordinator that never came up. Surface the error to the caller.
    if (deployAttempted && !deployed) {
      return { deployed: false, error: deployError };
    }

    // Wait for the respawned coordinator to actually answer before setting the
    // mode, closing the mode-set race. Best-effort: on timeout we still set the
    // mode (a brief mismatch beats never setting it). Skipped on the demo/offline
    // path (deployAttempted === false), which sets the mode optimistically.
    if (deployed) {
      const up = await waitForCoordinator();
      if (!up) console.error('Coordinator: readiness wait timed out — setting mode anyway.');
    }

    // Apply the pattern's mode to the (now-live) coordinator. Also runs in the
    // offline/demo path to update the UI optimistically. Never swallowed.
    try {
      await onModeChange?.(mode);
    } catch (err) {
      console.error('Coordinator: onModeChange failed:', err);
    }

    return { deployed, error: null };
  }, [roles, roleModels, models, engine, riskEstimate, serverLayout, deploy, onModeChange]);

  return { launch };
}
