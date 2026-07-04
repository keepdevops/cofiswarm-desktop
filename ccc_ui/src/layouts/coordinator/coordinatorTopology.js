import { NODE_W, NODE_H } from './coordinatorData';

// Derives the default relationship graph (edges + a readable node layout) for a
// coordination pattern over whatever agents are in the roster. The wizard
// offers a richer taxonomy than the 4 backend modes, so each pattern gets a
// topology that communicates how its agents actually collaborate. Users can
// still draw/delete edges on top; this is only the starting point + Reset target.

const COL = 240;   // horizontal step between columns
const ROW = 150;   // vertical step between rows
const PADX = 40;
const PADY = 40;

const mk = (from, to) => ({ id: `t:${from}->${to}`, from, to });
const at = (x, y) => ({ x, y });

// Center a single node over a row of `count` columns starting at PADX.
const centerX = (count) => PADX + Math.max(0, (count - 1)) * COL / 2;

export const PATTERN_CAPTIONS = {
  orchestrator: 'Central manager delegates to each specialized worker.',
  fanout: 'Source fans out to workers in parallel, then results reduce to an aggregator.',
  hierarchical: 'A root manager oversees sub-managers, each leading leaf agents.',
  pipeline: 'Each agent hands its output to the next in a fixed chain.',
  router: 'A classifier routes each request to a candidate agent.',
  swarm: 'Independent peers coordinate loosely around a ring.',
  debate: 'A moderator pits agents against each other to critique and refine.',
  reflective: 'Agents loop: generate → critique → improve, then repeat.',
};

// Column count that keeps a row of `n` items roughly as wide as it is tall,
// so long rosters wrap into a balanced grid instead of one huge line.
const gridCols = (n) => Math.max(1, Math.ceil(Math.sqrt(n)));

function chain(ids) {
  const cols = Math.max(4, gridCols(ids.length));
  const positions = {};
  ids.forEach((id, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    // Serpentine so consecutive agents stay adjacent when the chain wraps.
    const col = r % 2 === 0 ? c : (cols - 1 - c);
    positions[id] = at(PADX + col * COL, PADY + r * ROW);
  });
  const edges = ids.slice(1).map((id, i) => mk(ids[i], id));
  return { edges, positions };
}

function star(ids, { vertical } = {}) {
  const [root, ...workers] = ids;
  const positions = {};
  const edges = workers.map((w) => mk(root, w));
  if (vertical) {
    const rows = Math.max(4, gridCols(workers.length));
    positions[root] = at(PADX, PADY + Math.max(0, rows - 1) * 55);
    workers.forEach((w, i) => {
      positions[w] = at(PADX + 300 + Math.floor(i / rows) * COL, PADY + (i % rows) * 110);
    });
  } else {
    const cols = Math.max(3, gridCols(workers.length));
    positions[root] = at(centerX(Math.min(cols, workers.length)), PADY);
    workers.forEach((w, i) => {
      positions[w] = at(PADX + (i % cols) * COL, PADY + ROW + 30 + Math.floor(i / cols) * ROW);
    });
  }
  return { edges, positions };
}

function fanout(ids) {
  if (ids.length < 3) return chain(ids);
  const source = ids[0], reducer = ids[ids.length - 1];
  const workers = ids.slice(1, -1);
  const positions = {};
  const midY = PADY + Math.max(0, workers.length - 1) * 60;
  positions[source] = at(PADX, midY);
  positions[reducer] = at(PADX + 2 * COL, midY);
  const edges = [];
  workers.forEach((w, i) => {
    positions[w] = at(PADX + COL, PADY + i * 120);
    edges.push(mk(source, w));
    edges.push(mk(w, reducer));
  });
  return { edges, positions };
}

function hierarchical(ids) {
  if (ids.length <= 3) return star(ids);
  const [root, ...rest] = ids;
  const m = Math.min(3, rest.length);
  const managers = rest.slice(0, m);
  const leaves = rest.slice(m);
  const positions = {};
  const edges = [];
  positions[root] = at(centerX(m), PADY);
  managers.forEach((mgr, j) => {
    positions[mgr] = at(PADX + j * COL, PADY + ROW);
    edges.push(mk(root, mgr));
  });
  leaves.forEach((leaf, k) => {
    const mgr = managers[k % m];
    positions[leaf] = at(PADX + (k % m) * COL + (Math.floor(k / m)) * 40,
      PADY + 2 * ROW + Math.floor(k / m) * 90);
    edges.push(mk(mgr, leaf));
  });
  return { edges, positions };
}

function debate(ids) {
  if (ids.length < 3) return chain(ids);
  const [moderator, ...players] = ids;
  const positions = {};
  const edges = [];
  positions[moderator] = at(centerX(2), PADY);
  players.forEach((p, i) => {
    const side = i % 2;            // 0 = left, 1 = right
    const rowN = Math.floor(i / 2);
    positions[p] = at(PADX + side * 2 * COL, PADY + ROW + rowN * 140);
    edges.push(mk(moderator, p));
    if (side === 1) edges.push(mk(players[i - 1], p)); // pair the two sides
  });
  return { edges, positions };
}

function reflective(ids) {
  const { edges, positions } = chain(ids);
  if (ids.length > 1) edges.push(mk(ids[ids.length - 1], ids[0])); // loop back
  return { edges, positions };
}

function swarm(ids) {
  const n = ids.length;
  if (n < 3) return chain(ids);
  const r = Math.min(260, 120 + n * 12);
  const cx = PADX + r + NODE_W / 2;
  const cy = PADY + r + NODE_H / 2;
  const positions = {};
  ids.forEach((id, i) => {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    positions[id] = at(
      Math.round(cx + r * Math.cos(ang) - NODE_W / 2),
      Math.round(cy + r * Math.sin(ang) - NODE_H / 2),
    );
  });
  const edges = ids.map((id, i) => mk(id, ids[(i + 1) % n]));
  return { edges, positions };
}

const BUILDERS = {
  orchestrator: (ids) => star(ids),
  router: (ids) => star(ids, { vertical: true }),
  fanout,
  hierarchical,
  pipeline: chain,
  reflective,
  swarm,
  debate,
};

/**
 * Returns { edges, positions, caption } for the pattern applied to `agents`.
 * Edges use deterministic ids so re-applying is idempotent; positions is a map
 * of agentId → {x, y}. Empty/singleton rosters yield no edges.
 */
export function patternTopology(patternId, agents) {
  const ids = (agents || []).map((a) => a.id);
  const caption = PATTERN_CAPTIONS[patternId] || '';
  if (ids.length === 0) return { edges: [], positions: {}, caption };
  if (ids.length === 1) return { edges: [], positions: { [ids[0]]: at(PADX, 220) }, caption };
  const build = BUILDERS[patternId] || chain;
  const { edges, positions } = build(ids);
  return { edges, positions, caption };
}
