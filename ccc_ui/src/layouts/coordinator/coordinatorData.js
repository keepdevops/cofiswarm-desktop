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

export const MODELS = [
  'claude-3-5-sonnet', 'gpt-4o-2024-08-06', 'groq-llama-3.3-70b',
  'gemini-2.0-flash', 'grok-3-beta', 'qwen2.5-coder', 'deepseek-v3',
  'mixtral-8x7b', 'gemma-2-9b',
];

// ids MUST be the strings the proxy dispatches on (proxy_configure_spawn.cpp):
// llama | mlx | vllm. This list said 'llamacpp', which the proxy does not know —
// spawn fell through its final else and started llama-server anyway, so it
// looked correct, while every explicit `backend == "llama"` test missed it: the
// health probe took the wrong branch, KV-pressure metrics were unclassified, and
// the deliberate 5s stagger between llama servers never applied.
export const BACKENDS = [
  { id: 'llama', label: 'llama.cpp (llama-server)' },
  { id: 'vllm', label: 'vLLM' },
  { id: 'mlx', label: 'MLX' },
];

// Ids that older saved configs may carry, mapped to what the proxy understands.
const BACKEND_ALIASES = { llamacpp: 'llama', 'llama.cpp': 'llama', llama_cpp: 'llama' };

/** Normalise any stored backend id to a proxy-recognised one. */
export function normalizeBackend(id) {
  if (!id) return '';
  return BACKEND_ALIASES[id] || id;
}

// Backend for an agent that names none. Was 'mlx', which is Apple-Silicon-only:
// on a Linux/CUDA host every backend-less agent became an MLX agent that could
// never start. llama.cpp is the one backend that runs on every supported host.
export const DEFAULT_BACKEND = 'llama';

// Default roster + execution graph mirrored from the reference design. Node
// coordinates are the initial graph layout; the wizard clones this so edits
// never mutate the module-level defaults.
export const DEFAULT_AGENTS = [
  { id: 'lead', name: 'Lead Orchestrator', model: 'claude-3-5-sonnet', role: 'Decompose goals and delegate to workers', backend: 'mlx', x: 40, y: 40 },
  { id: 'research', name: 'Research Specialist', model: 'gpt-4o-2024-08-06', role: 'Gather and synthesize external knowledge', backend: 'vllm', x: 300, y: 40 },
  { id: 'code', name: 'Code & Tool Agent', model: 'groq-llama-3.3-70b', role: 'Code generation and tool execution', backend: 'vllm', x: 560, y: 40 },
  { id: 'critic', name: 'Critic Validator', model: 'gemini-2.0-flash', role: 'Critique and validate proposed answers', backend: 'mlx', x: 820, y: 40 },
  { id: 'synth', name: 'Synthesizer', model: 'grok-3-beta', role: 'Merge agent outputs into a final answer', backend: 'mlx', x: 150, y: 230 },
  { id: 'exec', name: 'Executor', model: 'qwen2.5-coder', role: 'Execute the validated plan', backend: 'llama', x: 410, y: 230 },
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
    backend: normalizeBackend(r.engine || r.backend) || DEFAULT_BACKEND,
    // Per-agent KV levers, seeded from the live role. Editable in the wizard so
    // the OOM gate can be brought under budget without leaving the Coordinator.
    context: Number(r.context) > 0 ? Number(r.context) : undefined,
    ctx_cap: Number(r.ctx_cap) > 0 ? Number(r.ctx_cap) : undefined,
    // Read-only: an existing role deploys with its own flash_attn (q8_0 KV), so
    // the OOM gate must see it to charge the right KV rate.
    flash_attn: r.flash_attn === true ? true : undefined,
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
    nodes: (agents || []).map((a) => {
      const node = {
        name: a.name,
        model: a.model || '',
        backend: normalizeBackend(a.backend) || DEFAULT_BACKEND,
        role: a.role || '',
        x: Number(a.x) || 0,
        y: Number(a.y) || 0,
      };
      // Per-agent KV levers ride along so a saved graph restores the contexts it
      // was tuned with. Omitted rather than zeroed when unset: sanitize_graph
      // whitelists these two by number, and a restored node with no `context` is
      // what build_port_groups chokes on at deploy.
      if (Number(a.context) > 0) node.context = Number(a.context);
      if (Number(a.ctx_cap) > 0) node.ctx_cap = Number(a.ctx_cap);
      return node;
    }),
  };
}
/**
 * Rebuild wizard agent nodes from a saved graph snapshot. Topology (name, model,
 * role, x/y) comes from the preset node; per-agent context/ctx_cap/temperature are
 * taken from the live role by name (falling back to the node only for drawn-only
 * nodes absent from the live config), so a stale preset can't clobber the running
 * swarm. temperature guards on finiteness because 0 is a valid (deterministic) value.
 */
export function nodesToAgents(nodes, liveRoles = []) {
  const liveByName = new Map((liveRoles || []).map((r) => [r.name, r]));
  const pickNum = (v) => (Number(v) > 0 ? Number(v) : undefined);
  const pickTemp = (v) =>
    (v != null && Number.isFinite(Number(v)) ? Number(v) : undefined);
  return (Array.isArray(nodes) ? nodes : []).map((n, i) => {
    const live = liveByName.get(n.name);
    return {
      id: n.name,
      name: n.name,
      model: n.model || '',
      role: n.role || `${n.name} agent`,
      backend: normalizeBackend(n.backend) || DEFAULT_BACKEND,
      context: pickNum(live?.context) ?? pickNum(n.context),
      ctx_cap: pickNum(live?.ctx_cap) ?? pickNum(n.ctx_cap), 
      // Live role only: a drawn-only node deploys without flash_attn
      // (buildDeployRoster doesn't set it), so it must be charged f16 KV.
      flash_attn: live?.flash_attn === true ? true : undefined,
      temperature: pickTemp(live?.temperature) ?? pickTemp(n.temperature),
      x: Number.isFinite(n.x) ? n.x : 40 + (i % 4) * 260,
      y: Number.isFinite(n.y) ? n.y : 40 + Math.floor(i / 4) * 190,
    };
  });
}
export { shortModel };
