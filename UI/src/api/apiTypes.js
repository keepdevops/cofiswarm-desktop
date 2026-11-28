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
 * @property {ConfigureBudget} [budget] the proxy's memory budget for the roster
 */

/**
 * @typedef {Object} BudgetGroup  one server's share of the memory budget
 * @property {number} port
 * @property {string} pool
 * @property {number} weights_gb      raw weight file size, NOT the pool's weights
 * @property {number} kv_gb
 * @property {number|null} ctx       context after the budget (null: reserved row)
 * @property {number|null} requested_ctx
 * @property {boolean} shrunk
 * @property {string} note
 * @property {string} [model]         model basename, no .gguf (absent on an older proxy)
 * @property {string} [backend]       llama | mlx | vllm
 * @property {string[]} [agents]      agent names served by this server
 * @property {boolean} [reserved]     an engine the plan does not size; ctx is null
 */

/**
 * @typedef {Object} ConfigureBudget  the proxy's memory verdict on a roster
 * @property {'low'|'medium'|'high'} band
 * @property {boolean} host_known     false: the proxy could not measure this host
 * @property {'vram'|'ram'|''} tight_pool
 * @property {number} projected_gb
 * @property {number} budget_gb
 * @property {Record<string, {usable_gb: number, weights_gb: number, kv_gb: number}>} pools
 *   pool totals (weights include reserved memory and per-server overhead)
 * @property {BudgetGroup[]} groups
 * @property {''|'off'|'nothing to size'|'unknown host'} [reason]  why there is no band (absent on an older proxy)
 */

/** @typedef {'up'|'down'|null} Verdict  the user's vote on a run; null is no vote */

/**
 * @typedef {Object} RunOutcomeSaved  PUT /api/history/:run_id/outcome
 * @property {true} ok
 * @property {string} run_id
 * @property {Verdict} outcome
 * @property {Verdict} previous      the verdict this vote replaced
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

const BANDS = ['low', 'medium', 'high'];
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** @returns {value is ConfigureBudget} */
export function isConfigureBudget(value) {
  return isObject(value) && BANDS.includes(value.band) && typeof value.host_known === 'boolean'
    && typeof value.tight_pool === 'string' && finite(value.projected_gb) && finite(value.budget_gb)
    && isObject(value.pools) && Object.values(value.pools).every(
      (p) => isObject(p) && finite(p.usable_gb) && finite(p.weights_gb) && finite(p.kv_gb))
    && Array.isArray(value.groups) && value.groups.every(
      (g) => isObject(g) && Number.isInteger(g.port) && typeof g.pool === 'string'
        && finite(g.weights_gb) && finite(g.kv_gb)
        && (finite(g.ctx) || (g.reserved === true && g.ctx === null))
        && (g.model === undefined || typeof g.model === 'string')
        && (g.backend === undefined || typeof g.backend === 'string')
        && (g.agents === undefined || (Array.isArray(g.agents) && g.agents.every((n) => typeof n === 'string'))))
    && (value.reason === undefined || typeof value.reason === 'string');
}

/**
 * A `graph_stop` event: the critic accepted the work in `round` (1-based) of `rounds`.
 * @returns {value is {round: number, rounds: number}}
 */
export function isGraphStop(value) {
  return isObject(value) && Number.isInteger(value.round) && Number.isInteger(value.rounds)
    && value.round >= 1 && value.round <= value.rounds;
}

/**
 * A `route` event: a routed graph's router chose which candidates run. `fallback` means
 * it chose none it could use, so every candidate ran; `reason` says why.
 * @returns {value is {router: string, selected: string[], skipped: string[], fallback: boolean, reason?: string}}
 */
export function isRouteEvent(value) {
  const names = (list) => Array.isArray(list) && list.every((n) => typeof n === 'string');
  return isObject(value) && typeof value.router === 'string' && value.router !== ''
    && names(value.selected) && names(value.skipped) && typeof value.fallback === 'boolean'
    && (value.reason === undefined || typeof value.reason === 'string');
}

/** @returns {value is Verdict} */
export function isVerdict(value) {
  return value === 'up' || value === 'down' || value === null;
}

/** @returns {value is {ok: true, run_id: string, session_id?: string}} a history entry that was stored (session_id: on a new entry only) */
export function isHistorySaved(value) {
  return isObject(value) && value.ok === true && typeof value.run_id === 'string' && value.run_id !== '';
}

/** @returns {value is RunOutcomeSaved} */
export function isRunOutcomeSaved(value) {
  return isObject(value) && value.ok === true && typeof value.run_id === 'string'
    && isVerdict(value.outcome) && isVerdict(value.previous);
}

/** @returns {value is {lesson: string|null, agent: string}} a lesson written (null: nothing reusable) */
export function isLessonWritten(value) {
  return isObject(value) && typeof value.agent === 'string'
    && (value.lesson === null || (typeof value.lesson === 'string' && value.lesson !== ''));
}

/** A non-negative integer. */
export const count = (n) => Number.isInteger(n) && n >= 0;

/** @returns {value is {run_id: string, prompt: string, lesson: string, ups: number, downs: number, created_at: string}} */
export function isLessonRow(value) {
  return isObject(value) && typeof value.run_id === 'string' && value.run_id !== ''
    && typeof value.prompt === 'string' && typeof value.lesson === 'string' && value.lesson !== ''
    && count(value.ups) && count(value.downs) && typeof value.created_at === 'string';
}

/** @returns {value is {lessons: object[], total: number, limit: number, offset: number}} one page of lessons */
export function isLessonPage(value) {
  return isObject(value) && Array.isArray(value.lessons) && value.lessons.every(isLessonRow)
    && count(value.total) && count(value.limit) && count(value.offset);
}

/** @returns {value is {deleted: boolean}} the store says whether a lesson was removed */
export function isLessonDeleted(value) {
  return isObject(value) && typeof value.deleted === 'boolean';
}

/** @returns {value is {tuned: object, landing_gb: number, band: string, reason: string}} */
export function isAutotunePlan(value) {
  return isObject(value) && isObject(value.tuned) && finite(value.landing_gb)
    && typeof value.band === 'string' && typeof value.reason === 'string'
    && Object.values(value.tuned).every(
      (c) => isObject(c) && (c.context === undefined || Number.isInteger(c.context))
        && (c.model === undefined || typeof c.model === 'string'));
}
