// Synthesizer-routing notes surfaced as a popup when a Coordinator pattern is
// selected (PatternRoutingModal). Documents the verified 2026-07-10 finding —
// see docs/synthesis-routing.md — that of the three `synthesis`-tagged agents
// (synthesis / scout / mlx-scout) only `synthesis` runs as the cascade reducer;
// scout and mlx-scout are idle fallbacks (~3.5 GB) that only `flat` broadcasts
// reach. Notes are keyed by base mode (PATTERN_TO_MODE), so every pattern that
// shares a mode shares one accurate note. Pure data — no state, no side effects.
import { PATTERN_TO_MODE, PATTERNS } from './coordinatorData';
import { patternTopology } from './coordinatorTopology';

// The three agents that carry the `synthesis` tag today, with the port each is
// folded onto and whether the active routing actually uses it.
export const SYNTHESIS_AGENTS = [
  { name: 'synthesis', port: 8081, model: 'Llama-3.1-8B', role: 'active reducer' },
  { name: 'scout', port: 8083, model: 'gemma-2-2b', role: 'unused fallback' },
  { name: 'mlx-scout', port: 8082, model: 'Llama-3.2-1B (MLX)', role: 'unused fallback · KV blind spot' },
];

// Per-base-mode routing note: does the mode reach scout / mlx-scout, and why.
// `tone` drives the accent (info = expected, warn = a footgun to know about).
const MODE_NOTES = {
  cascade: {
    reaches: false, tone: 'info',
    detail: 'The reduce step resolves to the agent named `synthesis` (:8081) — the first `synthesis`-tagged agent in the roster. `scout` and `mlx-scout` are never selected; they sit idle as fallbacks.',
  },
  pipeline: {
    reaches: false, tone: 'info',
    detail: 'Output flows through the named terminal synthesizer in the chain. `scout` and `mlx-scout` are not part of the pipeline, so no prompt reaches them.',
  },
  router: {
    reaches: false, tone: 'info',
    detail: 'The classifier selects agents by task tag. `synthesis`-tagged agents are only picked under a docs/summary policy, so `scout` and `mlx-scout` are effectively unused here.',
  },
  flat: {
    reaches: true, tone: 'warn',
    detail: 'Flat broadcasts the prompt to **every** agent with no reducer — so `scout` **and** `mlx-scout` both receive it here. This is the only mode that routes to them.',
  },
};

const FALLBACK = {
  reaches: false, tone: 'info',
  detail: 'No dedicated routing to `scout` or `mlx-scout` in this mode.',
};

/**
 * Reachability of a roster under a pattern's derived topology — the general
 * form of the scout / mlx-scout finding. The wizard deploys each pattern via
 * patternTopology(); an agent the topology wires with no edge is deployed
 * (costs RAM) but never invoked. Edge-less topologies (parallel swarm) are a
 * full broadcast, so every agent runs.
 *
 * Returns { broadcast, unreachable } where `unreachable` is the roster agents
 * left out (empty when broadcast). Never throws — a bad roster yields no flags.
 */
/**
 * Roster agents that a concrete edge set leaves with no connection (neither
 * source nor target) — i.e. deployed but never invoked. An empty edge set means
 * a broadcast (flat/swarm) where every agent runs, so nothing is unreachable.
 * Pure and total: used by both the pattern popup and the Configure roster, where
 * a freshly-added agent starts with no edges and so is flagged immediately.
 */
export function unreachableInGraph(agents = [], edges = []) {
  const roster = Array.isArray(agents) ? agents.filter(Boolean) : [];
  if (roster.length === 0 || !Array.isArray(edges) || edges.length === 0) return [];
  const touched = new Set();
  edges.forEach((e) => { if (e && e.from) touched.add(e.from); if (e && e.to) touched.add(e.to); });
  return roster.filter((a) => !touched.has(a.id));
}

export function reachabilityFor(patternId, agents = [], liveEdges = null) {
  const roster = Array.isArray(agents) ? agents.filter(Boolean) : [];
  if (roster.length === 0) return { broadcast: false, unreachable: [] };
  // Prefer the live graph the user has actually drawn (Configure step); fall
  // back to the pattern's derived topology (Pattern-pick step, before apply).
  // A fresh pattern wires every agent, so stranding only surfaces once the
  // graph is hand-edited or a sparse saved graph is loaded.
  let edges = Array.isArray(liveEdges) && liveEdges.length > 0 ? liveEdges : null;
  if (!edges) {
    try {
      edges = patternTopology(patternId, roster).edges || [];
    } catch (err) {
      // A topology builder failing must not blank the popup — log and treat the
      // pattern as a broadcast (no false "unreachable" claims).
      console.error('reachabilityFor: patternTopology failed:', err);
      return { broadcast: true, unreachable: [] };
    }
  }
  if (edges.length === 0) return { broadcast: true, unreachable: [] };
  return { broadcast: false, unreachable: unreachableInGraph(roster, edges) };
}

/**
 * Allow-list gap: roster agents a mode's server-side `agents` allow-list would
 * exclude from the run (the OTHER way an agent goes uninvoked — cascade/pipeline
 * restrict the fan-out to a named subset). An empty/absent allow-list means the
 * mode runs the full roster, so nothing is excluded. The synthesizer is always
 * kept (it runs the reduce step even when not in the fan-out list). Returns the
 * excluded roster agents; never throws on odd input.
 */
export function allowListGap(agents = [], allowList = [], synthesizer = null) {
  const roster = Array.isArray(agents) ? agents.filter(Boolean) : [];
  const list = Array.isArray(allowList) ? allowList.filter((n) => typeof n === 'string') : [];
  if (roster.length === 0 || list.length === 0) return [];
  const allowed = new Set(list);
  if (synthesizer) allowed.add(synthesizer);
  return roster.filter((a) => !allowed.has(a.name) && !allowed.has(a.id));
}

/**
 * Resolve the routing note for a selected pattern id. Returns a stable shape
 * ({ patternName, mode, reaches, tone, detail, agents, reach }) so the modal can
 * render without null-checks. `agents` (the live wizard roster) drives the
 * unreachable-agent flag; omit it to skip reachability. Unknown ids fall back to
 * a safe generic note rather than throwing, so a new pattern never crashes.
 */
export function routingNoteFor(patternId, agents = [], liveEdges = null) {
  const mode = PATTERN_TO_MODE[patternId];
  const note = (mode && MODE_NOTES[mode]) || FALLBACK;
  const patternName = PATTERNS.find((p) => p.id === patternId)?.name || patternId || 'this pattern';
  return {
    patternName,
    mode: mode || 'custom',
    reaches: note.reaches,
    tone: note.tone,
    detail: note.detail,
    agents: SYNTHESIS_AGENTS,
    reach: reachabilityFor(patternId, agents, liveEdges),
  };
}
