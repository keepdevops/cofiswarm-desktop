/**
 * Types for the UI's API client, as JSDoc (the project has no TypeScript), and
 * the runtime guards that check a response before the UI uses it. Guards are
 * deliberately shallow: they reject the wrong kind of document (an error page,
 * an array where an object belongs) and leave field-level defaults to callers.
 */

/**
 * @typedef {RequestInit & { base?: string }} RequestOptions
 *   fetch options plus `base`, the route family (API_BASE by default).
 */

/**
 * @typedef {Object} AgentConfig
 * @property {string} name
 * @property {string} [model]
 * @property {number} [port]
 * @property {string} [backend]   llama | mlx | vllm | docker | docker-vllm
 * @property {string} [system_prompt]
 */

/**
 * @typedef {Object} SwarmConfig
 * @property {AgentConfig[]} agents
 * @property {Object} [coordinator]
 * @property {Object} [ui]
 * @property {Object} [rag]
 */

/**
 * @typedef {Object} PressureEntry  one server's KV reading (/api/pressure)
 * @property {number} port
 */

/**
 * @typedef {Object} GraphPreset
 * @property {string} name
 * @property {Array<Object>} [nodes]
 * @property {Array<Object>} [edges]
 */

/**
 * @typedef {Object} PlannedServer  one server /api/configure would run
 * @property {number} port           the real port, chosen by the proxy
 * @property {string} backend        llama | mlx | vllm | docker | docker-vllm
 * @property {string} model          display name (no directory, no .gguf)
 * @property {string} model_path
 * @property {string[]} agents
 * @property {number} parallel       slots
 * @property {number} context        context after the memory budget
 * @property {number} cache_ram_mib  --cache-ram from the budget (-1 = unset)
 * @property {'keep'|'start'} action keep = already running unchanged
 */

/**
 * @typedef {Object} ConfigurePlan  POST /api/configure/plan
 * @property {'plan'} status
 * @property {PlannedServer[]} servers
 * @property {number[]} stop          running ports the launch would stop
 * @property {{agent: string, field: string, message: string}[]} [problems] backend/model refusals
 */

/** @returns {value is Record<string, unknown>} */
export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @returns {value is unknown[]} */
export function isArray(value) {
  return Array.isArray(value);
}

/** @returns {value is SwarmConfig} */
export function isSwarmConfig(value) {
  return isObject(value) && Array.isArray(value.agents);
}

/** @returns {value is PressureEntry[]} */
export function isPressureList(value) {
  return Array.isArray(value);
}

/** @returns {value is ConfigurePlan} */
export function isProblemList(value) {
  return Array.isArray(value) && value.every(
    (p) => isObject(p) && typeof p.agent === 'string' && typeof p.field === 'string'
      && typeof p.message === 'string');
}

export function isConfigurePlan(value) {
  return isObject(value) && Array.isArray(value.servers) && Array.isArray(value.stop)
    && value.servers.every((s) => isObject(s) && Number.isInteger(s.port) && Array.isArray(s.agents))
    && (value.problems === undefined || isProblemList(value.problems));
}
