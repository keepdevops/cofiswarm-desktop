// The Workspace "Message pathways" DAG for the ACTIVE mode. The Configure
// canvas is what Launch deployed; once the Orchestration dropdown switches
// mode, the coordinator runs that mode's own topology, so the view is rebuilt
// from the mode's coordinator config (/api/modes/<m>/agents) or, for the Python
// orchestrate modes, from the role picks. View-only: it never writes the canvas.
import { patternTopology } from './coordinatorTopology';
import { ROLE_KEYS } from './OrchestrationBar';

const mk = (from, to) => ({ id: `m:${from}->${to}`, from, to });
const uniq = (list) => [...new Set(list.filter((n) => typeof n === 'string' && n))];

// A node per name. Canvas agents keep their data (model, backend) and, when
// `keepXY`, their drawn position; ids are names (rolesToAgents/nodesToAgents).
function nodes(names, canvas, positions = {}, keepXY = false) {
  const byName = Object.fromEntries(canvas.map((a) => [a.name || a.id, a]));
  return names.map((name) => {
    const base = byName[name] ? { ...byName[name], id: name, name } : { id: name, name };
    if (keepXY && Number.isFinite(base.x) && Number.isFinite(base.y)) return base;
    return { ...base, ...(positions[name] || {}) };
  });
}

function layout(patternId, names) {
  return patternTopology(patternId, names.map((id) => ({ id })));
}

function grid(names, canvas) {
  return { agents: nodes(names, canvas, layout('swarm', names).positions), edges: [] };
}

// Same rule as router_classifier::choose_classifier: first `planning`-tagged
// agent, else the first agent. A mode-config `classifier` is not reported by
// GET /api/modes/<m>/agents, so it cannot be honoured here.
function routerView(names, canvas, live) {
  const tagged = live.find((a) => names.includes(a?.name)
    && Array.isArray(a.tags) && a.tags.includes('planning'));
  const classifier = tagged ? tagged.name : names[0];
  const ordered = [classifier, ...names.filter((n) => n !== classifier)];
  const { positions } = layout('router', ordered);
  return {
    agents: nodes(ordered, canvas, positions),
    edges: ordered.slice(1).map((n) => mk(classifier, n)),
  };
}

// Cascade: every agent answers in parallel; a configured synthesizer merges
// them. Without one the coordinator emits the parallel outputs only.
function cascadeView(names, synth, canvas) {
  if (!synth) return grid(names, canvas);
  const workers = names.filter((n) => n !== synth);
  const ordered = [synth, ...workers];
  const { positions } = layout('orchestrator', ordered);
  return { agents: nodes(ordered, canvas, positions), edges: workers.map((w) => mk(w, synth)) };
}

// Pipeline: the effective agent order is the stage order (a name may repeat),
// then the last stage hands to the synthesizer when one is configured.
function pipelineView(seq, synth, canvas) {
  const stages = synth ? [...seq, synth] : seq;
  const names = uniq(stages);
  const { positions } = layout('pipeline', names);
  const edges = new Map();
  for (let i = 1; i < stages.length; i += 1) {
    if (stages[i - 1] !== stages[i]) edges.set(`${stages[i - 1]}->${stages[i]}`, mk(stages[i - 1], stages[i]));
  }
  return { agents: nodes(names, canvas, positions), edges: [...edges.values()] };
}

function graphView(cfg, canvas) {
  const wire = (cfg.edges || []).filter((e) => e && typeof e.from === 'string' && typeof e.to === 'string');
  const names = uniq([...(cfg.agents || []), ...wire.flatMap((e) => [e.from, e.to])]);
  if (!wire.length) return grid(names, canvas);
  // A drawn graph keeps the canvas positions when every node is on it.
  const onCanvas = new Set(canvas.map((a) => a.name || a.id));
  const keepXY = names.every((n) => onCanvas.has(n));
  const { positions } = layout('swarm', names);
  return { agents: nodes(names, canvas, positions, keepXY), edges: wire.map((e) => mk(e.from, e.to)) };
}

// Python modes: the role pair from the Orchestration bar, in run order.
// critic_debate loops back until the critic says SHIP.
function pythonView(mode, roleParams, liveNames, canvas) {
  const roles = (ROLE_KEYS[mode] || []).map(([key]) => roleParams?.[key]).filter(Boolean);
  if (roles.length < 2) return grid(liveNames, canvas);
  const [a, b] = roles;
  if (a === b) return grid([a], canvas);
  const { positions } = layout('pipeline', [a, b]);
  const edges = [mk(a, b)];
  if (mode === 'critic_debate') edges.push(mk(b, a));
  return { agents: nodes([a, b], canvas, positions), edges };
}

/**
 * Returns { agents, edges, caption } for the active mode, or null when the
 * canvas should be shown as-is (no mode, an unknown mode, or a C++ mode whose
 * config has not loaded).
 */
export function modeGraphView({
  mode, modes = [], cfg = null, roleParams = {}, canvasAgents = [], liveAgents = [],
}) {
  const info = modes.find((m) => m.name === mode);
  if (!mode || !info) return null;
  const liveNames = uniq(liveAgents.map((a) => (typeof a === 'string' ? a : a?.name)));
  const desc = info.description || '';
  if (info.backend === 'python') {
    return { ...pythonView(mode, roleParams, liveNames, canvasAgents), caption: desc };
  }
  if (!cfg) return null;
  const names = uniq(cfg.agents || []);
  const synth = typeof cfg.synthesizer === 'string' && cfg.synthesizer ? cfg.synthesizer : null;
  if (info.kind === 'graph') {
    return { ...graphView(cfg, canvasAgents), caption: `Drawn graph (${info.base_mode || 'cascade'} base).` };
  }
  let view;
  if (mode === 'pipeline') view = pipelineView((cfg.agents || []).filter(Boolean), synth, canvasAgents);
  else if (mode === 'cascade') view = cascadeView(names, synth, canvasAgents);
  else if (mode === 'router') view = routerView(names, canvasAgents, liveAgents);
  else view = grid(names, canvasAgents);
  return { ...view, caption: desc };
}
