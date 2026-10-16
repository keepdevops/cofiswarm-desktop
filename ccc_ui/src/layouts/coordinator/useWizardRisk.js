import { useMemo } from 'react';
import { computeRiskEstimate } from '../../components/SwarmConfig.risk';

/**
 * OOM gate computed from the EDITED wizard roster (not the static swarm-config),
 * so per-agent Context/ctx_cap edits actually move the block. Grouped by model
 * (no server_group), mirroring how the proxy folds llama agents onto one server.
 */
export function useWizardRisk({ agents, models, hostMemory, activeMode, activeAgents }) {
  return useMemo(() => {
    const roles = agents.map((a) => ({
      name: a.name, model: a.model, engine: a.backend,
      context: a.context, ctx_cap: a.ctx_cap, flash_attn: a.flash_attn,
    }));
    const selected = new Set(agents.map((a) => a.name));
    const roleModels = Object.fromEntries(
      agents.filter((a) => a.model).map((a) => [a.name, a.model]));
    return computeRiskEstimate(
      roles, selected, roleModels, models, hostMemory, activeMode, activeAgents);
  }, [agents, models, hostMemory, activeMode, activeAgents]);
}
