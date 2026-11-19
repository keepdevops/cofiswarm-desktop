import { useCallback } from 'react';
import { PATTERN_TO_MODE } from './coordinatorData';
import { buildDeployRoster } from './coordinatorRoster';
import { rosterBackendProblems, groupBackendProblems, backendFixHint } from './backendModelCheck';
import { fetchSwarmStatus } from '../../api/client';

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
export function useCoordinatorWiring({ brewConfig, deploy, onModeChange }) {
  const { roles, roleModels, models, engine } = brewConfig;

  const launch = useCallback(async (patternId, wizardAgents) => {
    const mode = PATTERN_TO_MODE[patternId] || 'cascade';

    // Deploy FIRST. /api/configure respawns the coordinator, which boots at its
    // default mode (router) — so any mode set before deploy is silently wiped,
    // and every non-router pattern would run as router. Set the mode afterwards,
    // once the freshly-spawned coordinator is up.
    let deployed = false;
    let deployAttempted = false;
    let sentAgents;
    let deployError = null;
    if (Array.isArray(roles) && roles.length > 0) {
      // The graph roster is the source of truth: every node runs, existing role
      // or wizard-added. New nodes get a synthesized role on an existing scanned
      // model; unresolved model paths fail loudly rather than deploy garbage.
      const { roles: deployRoles, selected, mergedModels, agentOverrides, unresolved } =
        buildDeployRoster(roles, wizardAgents, roleModels, models);
      if (unresolved.length > 0) {
        const err = new Error(
          `Assign a local scanned model to new node(s): ${unresolved.join(', ')}. ` +
          'New agents need a real model path (bare names fail MLX/llama validation).');
        console.error('Coordinator: unresolved node models:', unresolved);
        return { deployed: false, error: err };
      }
      // A backend that cannot load its model (MLX given a .gguf after a Stack
      // engine switch, say) would only fail the proxy pre-flight. Refuse here,
      // naming the agents, before anything is stopped or respawned.
      const mismatched = rosterBackendProblems(wizardAgents);
      if (mismatched.length > 0) {
        const err = new Error(groupBackendProblems(mismatched)
          .map((g) => `${g.names.join(', ')}: ${g.message} ${backendFixHint(g.backend, models)}`)
          .join(' '));
        console.error('Coordinator: backend/model mismatch:', mismatched);
        return { deployed: false, error: err };
      }
      if (selected.size > 0) {
        deployAttempted = true;
        const result = await deploy({
          roles: deployRoles, selected, roleModels: mergedModels, agentOverrides,
          // Wizard launch: strip swarm-config port pins so the proxy packs every
          // model onto a single server (no duplicate loads across pinned ports).
          stripPorts: true,
          models, engine,
        });
        if (result?.ok) {
          deployed = true;
          sentAgents = result.agents;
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
    let modeError = null;
    try {
      const switched = await onModeChange?.(mode);
      if (switched === false) modeError = `Swarm launched, but switching to ${mode} failed.`;
    } catch (err) {
      console.error('Coordinator: onModeChange failed:', err);
      modeError = `Swarm launched, but switching to ${mode} failed: ${err.message}`;
    }

    return { deployed, error: null, modeError, sentAgents };
  }, [roles, roleModels, models, engine, deploy, onModeChange]);

  return { launch };
}
