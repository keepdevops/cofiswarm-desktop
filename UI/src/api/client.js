/**
 * The UI's single API client. Components, hooks and layouts import backend
 * calls from here and nowhere else in src/api (oxlint enforces it:
 * .oxlintrc.json). Every call below reaches the network through
 * httpClient.js, the one module that calls fetch.
 *
 * Wrappers live in per-domain modules (config, configure, graphs, modes,
 * orchestrate, outcomes, lessons, stream); this file is their public surface. Each name is
 * re-exported from the module it is defined in or from the swarmApi barrel,
 * so a test that mocks either path still intercepts it.
 *
 * Types: see apiTypes.js (SwarmConfig, AgentConfig, PressureEntry, GraphPreset).
 */

// Health, memory and KV readings (configApi.health.js)
export {
  checkHealth, fetchHostMemory, fetchKvPressure, fetchOrchestratePressure, fetchKvSlots, clearKvCache,
} from './swarmApi';
export { fetchAgentHealth } from './configApi';

// Models and roster (configApi.js)
export { fetchModels, fetchSwarmConfig, invalidateModelsCache } from './swarmApi';

// Launch, status, logs and shutdown (configureApi.js)
export { configureSwarm, fetchConfigureStatus, fetchLogs } from './swarmApi';
export { fetchSwarmStatus, saveRoster, shutdownSwarm, planConfigure, autotuneRoster } from './configureApi';

// Agents, history and modes (agentsApi.js, modesApi.js)
export { fetchAgents, fetchHistory, fetchModes, setActiveMode } from './swarmApi';
export { fetchModeAgents } from './modesApi';

// Named execution graphs (graphsApi.js)
export { fetchGraphPresets, fetchGraphPreset, saveGraphPreset, deleteGraphPreset } from './graphsApi';

// Streaming runs (streamApi*.js, orchestrateApi*.js)
export { submitPromptStream, submitPromptStreamMlx, clearMlxSession } from './swarmApi';
export {
  submitOrchestrateStream, splitIntoChunks, saveOrchestrateHistory, updateOrchestrateHistory,
} from './orchestrateApi';

// The user's verdict on a run (outcomesApi.js)
export { setRunOutcome } from './outcomesApi';

// Lessons from runs the user upvoted: write, list, delete (lessonsApi.js)
export { writeLesson, listLessons, deleteLesson } from './lessonsApi';

// Transport: ApiError and its status let callers tell API failures apart.
export { ApiError, isRefusedStatus } from './httpClient';
