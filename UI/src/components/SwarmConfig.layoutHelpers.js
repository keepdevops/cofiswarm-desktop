// shortName defined locally to avoid circular dep with SwarmConfig.helpers

const shortName = p => p.replace(/\.gguf$/, '').split('/').pop();

export function parseModelSizeBillions(modelPath) {
  const m = shortName(modelPath).match(/(\d+(?:\.\d+)?)b/i);
  return m ? Number(m[1]) : null;
}

/**
 * Mirror of ports_assign::assign_key (proxy_configure_ports_assign.h), used only
 * by the memory risk estimate to count a shared model once. Ports are never
 * predicted here: launches read them from POST /api/configure/plan. For llama, server_group is
 * a UI-only label: the same GGUF is one server regardless of it, and keying on
 * it here made the risk estimate count one shared load once per label.
 * Other backends keep server_group in the key, as the C++ does.
 */
export function agentGroupKey(engine, modelPath, serverGroup) {
  if (engine === 'llama') return `${engine}:${modelPath}`;
  return `${engine}:${modelPath}:${serverGroup || ''}`;
}

export const HEAVY_ROLES = new Set([
  'architect', 'programmer', 'debugger', 'optimizer', 'security', 'reviewer',
]);

export function chooseModelForRole(roleName, availableModels) {
  if (!availableModels.length) return null;
  const heavy = HEAVY_ROLES.has(roleName);
  const sorted = [...availableModels].sort((a, b) => {
    const sa = parseModelSizeBillions(a.path) ?? (heavy ? 0 : 999);
    const sb = parseModelSizeBillions(b.path) ?? (heavy ? 0 : 999);
    if (sa !== sb) return heavy ? sb - sa : sa - sb;
    return shortName(a.path).localeCompare(shortName(b.path));
  });
  return sorted[0]?.path ?? null;
}
