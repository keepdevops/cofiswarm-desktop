// Static data for the Coordinator pattern wizard: the selectable coordination
// patterns, the default agent roster + execution graph, and the model /
// inference-backend option lists. Pure data + tiny SVG icon components — no
// state, no side effects.
import React from 'react';

const ic = (paths) => (props) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" {...props}>
    {paths}
  </svg>
);

export const PATTERN_ICONS = {
  orchestrator: ic(<><circle cx="12" cy="4" r="2" /><circle cx="5" cy="20" r="2" /><circle cx="19" cy="20" r="2" /><path d="M12 6v4M12 10H5v8M12 10h7v8" /></>),
  fanout: ic(<><circle cx="4" cy="12" r="2" /><circle cx="20" cy="5" r="2" /><circle cx="20" cy="12" r="2" /><circle cx="20" cy="19" r="2" /><path d="M6 12h4M14 12h4M10 12l4-7M10 12l4 7" /></>),
  hierarchical: ic(<><path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M3 13l9 5 9-5" /></>),
  pipeline: ic(<><path d="M4 7h16M4 12h16M4 17h10" /></>),
  router: ic(<><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></>),
  swarm: ic(<><circle cx="9" cy="7" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M15 21v-1a3 3 0 0 1 3-3h1a3 3 0 0 1 3 3v1" /></>),
  debate: ic(<><path d="M12 3v18M6 7l-3 6h6l-3-6zM18 7l-3 6h6l-3-6zM4 21h16M8 3h8" /></>),
  reflective: ic(<><path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5" /></>),
};

export const PATTERNS = [
  { id: 'orchestrator', name: 'Orchestrator', desc: 'Central manager that decomposes goals and delegates to specialized workers.' },
  { id: 'fanout', name: 'Fan-Out / Map-Reduce', desc: 'Splits work across many agents in parallel then aggregates results.' },
  { id: 'hierarchical', name: 'Hierarchical', desc: 'Multi-tier management with managers overseeing teams of agents.' },
  { id: 'pipeline', name: 'Sequential Pipeline', desc: 'Tasks flow through a fixed chain of specialized agents in order.' },
  { id: 'router', name: 'Router', desc: 'Intelligently classifies requests and routes to the optimal agent.' },
  { id: 'swarm', name: 'Parallel Swarm', desc: 'Many independent agents work concurrently with loose coordination.' },
  { id: 'debate', name: 'Debate / Adversarial', desc: 'Multiple agents with opposing views critique and refine answers.' },
  { id: 'reflective', name: 'Reflective Loop', desc: 'Agents generate, critique, and iteratively improve their outputs.' },
];

// Real local weights served by this stack (from ccc_config/agents/*.json).
// GGUF files run under llama.cpp; the *-4bit dir runs under MLX.
export const MODELS = [
  'qwen2.5-coder-7b-instruct-q4_k_m.gguf',
  'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf',
  'gemma-2-2b-it-Q4_K_M.gguf',
  'Llama-3.2-1B-Instruct-4bit',
];

export const BACKENDS = [
  { id: 'mlx', label: 'MLX' },
  { id: 'vllm', label: 'vLLM' },
  { id: 'llamacpp', label: 'Llama.cpp' },
];

// Default roster + execution graph seeded from this stack's real agents
// (ccc_config/agents/*.json): model files, engines, and per-agent context/cap
// match the shipped config so the offline RiskAdvisor projection reflects real
// KV. Node coordinates are the initial graph layout; the wizard clones this so
// edits never mutate the module-level defaults. Ids match live role names, so
// when the coordinator reports roles the graph maps straight over by name.
export const DEFAULT_AGENTS = [
  { id: 'architect', name: 'Architect', model: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf', role: 'Designs system architecture, module boundaries, and technical roadmaps', backend: 'llamacpp', context: 4096, ctx_cap: 16384, x: 40, y: 40 },
  { id: 'foreman', name: 'Foreman', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Routes tasks to the right specialists and coordinates the swarm', backend: 'llamacpp', context: 2048, x: 300, y: 40 },
  { id: 'scout', name: 'Scout', model: 'gemma-2-2b-it-Q4_K_M.gguf', role: 'Researches options, gathers context, and summarises findings', backend: 'llamacpp', context: 2048, x: 560, y: 40 },
  { id: 'mlx-scout', name: 'MLX Scout', model: 'Llama-3.2-1B-Instruct-4bit', role: 'Lightweight MLX summarization and question decomposition', backend: 'mlx', context: 4096, x: 820, y: 40 },
  { id: 'programmer', name: 'Programmer', model: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf', role: 'Writes complete, production-ready implementation code', backend: 'llamacpp', context: 4096, ctx_cap: 16384, x: 40, y: 230 },
  { id: 'database', name: 'Database', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Designs schemas, queries, and data layer patterns', backend: 'llamacpp', context: 1024, ctx_cap: 16384, x: 300, y: 230 },
  { id: 'frontend', name: 'Frontend', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Implements UI components, layouts, and client-side logic', backend: 'llamacpp', context: 1024, ctx_cap: 16384, x: 560, y: 230 },
  { id: 'optimizer', name: 'Optimizer', model: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf', role: 'Profiles and improves performance, complexity, and resource usage', backend: 'llamacpp', context: 4096, ctx_cap: 16384, x: 820, y: 230 },
  { id: 'debugger', name: 'Debugger', model: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf', role: 'Finds and fixes bugs, traces errors, and isolates root causes', backend: 'llamacpp', context: 4096, ctx_cap: 16384, x: 40, y: 420 },
  { id: 'reviewer', name: 'Reviewer', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Reviews code for correctness, style, and maintainability', backend: 'llamacpp', context: 1024, ctx_cap: 16384, x: 300, y: 420 },
  { id: 'tester', name: 'Tester', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Writes and evaluates tests, verifies correctness and edge cases', backend: 'llamacpp', context: 1024, ctx_cap: 16384, x: 560, y: 420 },
  { id: 'security', name: 'Security', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Identifies vulnerabilities and hardens code against attacks', backend: 'llamacpp', context: 1024, ctx_cap: 16384, x: 820, y: 420 },
  { id: 'synthesis', name: 'Synthesizer', model: 'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', role: 'Merges multiple agent outputs into a single coherent response', backend: 'llamacpp', context: 1024, ctx_cap: 16384, x: 40, y: 610 },
];

export const DEFAULT_EDGES = [
  { id: 'e1', from: 'foreman', to: 'architect' },
  { id: 'e2', from: 'foreman', to: 'scout' },
  { id: 'e3', from: 'foreman', to: 'mlx-scout' },
  { id: 'e4', from: 'architect', to: 'programmer' },
  { id: 'e5', from: 'programmer', to: 'database' },
  { id: 'e6', from: 'programmer', to: 'frontend' },
  { id: 'e7', from: 'programmer', to: 'optimizer' },
  { id: 'e8', from: 'programmer', to: 'debugger' },
  { id: 'e9', from: 'debugger', to: 'reviewer' },
  { id: 'e10', from: 'reviewer', to: 'tester' },
  { id: 'e11', from: 'tester', to: 'security' },
  { id: 'e12', from: 'security', to: 'synthesis' },
];

export const NODE_W = 190;
export const NODE_H = 74;

// Maps each wizard pattern onto a coordinator-registered mode (flat, pipeline,
// cascade, router — see config/coordinatorSchema.js). The wizard offers a
// richer taxonomy than the backend implements, so several patterns share a
// mode; onModeChange is called with the mapped value at launch.
export const PATTERN_TO_MODE = {
  orchestrator: 'cascade',
  fanout: 'flat',
  hierarchical: 'cascade',
  pipeline: 'pipeline',
  router: 'router',
  swarm: 'flat',
  debate: 'cascade',
  reflective: 'pipeline',
};

const shortModel = (m) => (typeof m === 'string' ? m.split('/').pop() : '');

/**
 * Projects the live swarm roles + selected model map into the wizard's agent
 * shape, laid out on a 4-column grid. Falls back to DEFAULT_AGENTS when the
 * coordinator has no roles yet (offline / warming up).
 */
export function rolesToAgents(roles, roleModels = {}) {
  if (!Array.isArray(roles) || roles.length === 0) {
    return DEFAULT_AGENTS.map((a) => ({ ...a }));
  }
  return roles.map((r, i) => ({
    id: r.name,
    name: r.name,
    model: roleModels[r.name] || r.model || '',
    role: r.system_prompt || r.description || `${r.name} agent`,
    backend: r.engine || r.backend || 'mlx',
    // Per-agent KV levers, seeded from the live role. Editable in the wizard so
    // the OOM gate can be brought under budget without leaving the Coordinator.
    context: Number(r.context) > 0 ? Number(r.context) : undefined,
    ctx_cap: Number(r.ctx_cap) > 0 ? Number(r.ctx_cap) : undefined,
    // Per-agent sampling temperature. 0 is valid (deterministic), so guard on
    // finiteness rather than > 0.
    temperature: Number.isFinite(Number(r.temperature)) && r.temperature != null
      ? Number(r.temperature) : undefined,
    x: 40 + (i % 4) * 260,
    y: 40 + Math.floor(i / 4) * 190,
  }));
}

/**
 * Snapshot the wizard roster as UI-restore graph metadata (names + canvas
 * positions + per-node model/role/KV). Sent to the coordinator alongside the
 * edges so nodes added in the wizard survive a reload. Node identity persists by
 * NAME (edges are stored by name), so names should stay unique.
 */
export function graphSnapshot(agents) {
  return {
    nodes: (agents || []).map((a) => ({
      name: a.name,
      model: a.model || '',
      backend: a.backend || 'mlx',
      role: a.role || '',
      x: Number(a.x) || 0,
      y: Number(a.y) || 0,
      ...(Number(a.context) > 0 ? { context: Number(a.context) } : {}),
      ...(Number(a.ctx_cap) > 0 ? { ctx_cap: Number(a.ctx_cap) } : {}),
      ...(a.temperature != null && Number.isFinite(Number(a.temperature))
        ? { temperature: Number(a.temperature) } : {}),
    })),
  };
}

/**
 * Rebuild wizard agent nodes from a saved graph snapshot. Node id === name so
 * edges (persisted by name) map straight back; positions fall back to the grid.
 */
export function nodesToAgents(nodes) {
  return (Array.isArray(nodes) ? nodes : []).map((n, i) => ({
    id: n.name,
    name: n.name,
    model: n.model || '',
    role: n.role || `${n.name} agent`,
    backend: n.backend || 'mlx',
    context: Number(n.context) > 0 ? Number(n.context) : undefined,
    ctx_cap: Number(n.ctx_cap) > 0 ? Number(n.ctx_cap) : undefined,
    temperature: n.temperature != null && Number.isFinite(Number(n.temperature))
      ? Number(n.temperature) : undefined,
    x: Number.isFinite(n.x) ? n.x : 40 + (i % 4) * 260,
    y: Number.isFinite(n.y) ? n.y : 40 + Math.floor(i / 4) * 190,
  }));
}

export { shortModel };
