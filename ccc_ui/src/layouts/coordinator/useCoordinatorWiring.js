import { useCallback } from 'react';
import { PATTERN_TO_MODE } from './coordinatorData';

/**
 * Bridges the wizard to the live coordinator API. Given the app-wide
 * onModeChange + the useBrewConfig/useDeploy primitives, `launch(patternId,
 * wizardAgents)` sets the coordinator mode that matches the chosen pattern and
 * configures/launches the swarm with the roles the user kept (matched to real
 * role definitions by name, with the models chosen in the wizard).
 *
 * Returns a boolean success so the caller can still advance to the Workspace
 * in demo mode when the coordinator is offline. All failures are logged and
 * surfaced via useDeploy's status/statusMsg — never swallowed.
 */
export function useCoordinatorWiring({ brewConfig, deploy, onModeChange }) {
  const { roles, roleModels, models, engine, riskEstimate, serverLayout } = brewConfig;

  const launch = useCallback(async (patternId, wizardAgents) => {
    const mode = PATTERN_TO_MODE[patternId] || 'cascade';
    try {
      await onModeChange?.(mode);
    } catch (err) {
      console.error('Coordinator: onModeChange failed:', err);
    }

    // Nothing to deploy when the coordinator has no role catalogue (offline).
    if (!Array.isArray(roles) || roles.length === 0) return false;

    const roleNames = new Set(roles.map((r) => r.name));
    const kept = wizardAgents.filter((a) => roleNames.has(a.name));
    if (kept.length === 0) return false;

    const selected = new Set(kept.map((a) => a.name));
    const mergedModels = { ...roleModels };
    kept.forEach((a) => { if (a.model) mergedModels[a.name] = a.model; });

    try {
      await deploy({
        roles, selected, roleModels: mergedModels,
        models, engine, riskEstimate, layout: serverLayout,
      });
      return true;
    } catch (err) {
      console.error('Coordinator: deploy failed:', err);
      return false;
    }
  }, [roles, roleModels, models, engine, riskEstimate, serverLayout, deploy, onModeChange]);

  return { launch };
}
