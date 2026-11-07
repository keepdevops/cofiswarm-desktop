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
  swarm: 'Every agent answers the same request independently and concurrently — no handoff, no reduce.',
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

function star(ids) {
  const [root, ...workers] = ids;
  const cols = Math.max(3, gridCols(workers.length));
  const positions = { [root]: at(centerX(Math.min(cols, workers.length)), PADY) };
  const edges = workers.map((w) => mk(root, w));
  workers.forEach((w, i) => {
    positions[w] = at(PADX + (i % cols) * COL, PADY + ROW + 30 + Math.floor(i / cols) * ROW);
  });
  return { edges, positions };
}

// Router: a single classifier (first agent) routes each request to exactly one
// candidate. The classifier is the sole source — it gets one edge to every
// other agent, and candidates never hand off to each other (in-degree 1,
// out-degree 0 for every candidate). Candidates are laid out in a readable
// row-major grid to the right of the classifier, which sits vertically centered
// so its spokes fan out symmetrically.
function router(ids) {
  const [classifier, ...candidates] = ids;
  const cols = Math.max(1, Math.min(3, candidates.length));
  const rows = Math.ceil(candidates.length / cols);
  const positions = {
    [classifier]: at(PADX, PADY + Math.max(0, rows - 1) * ROW / 2),
  };
  candidates.forEach((c, i) => {
    positions[c] = at(
      PADX + 300 + (i % cols) * COL,
      PADY + Math.floor(i / cols) * ROW,
    );
  });
  const edges = candidates.map((c) => mk(classifier, c));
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

// Parallel swarm: every agent answers the same request independently and
// concurrently. There is no coordinator, no worker handoff, and no reduce/
// synthesis node — so the topology has NO edges. Agents are laid out on a
// balanced grid purely for readability.
function swarm(ids) {
  const cols = Math.max(1, gridCols(ids.length));
  const positions = {};
  ids.forEach((id, i) => {
    positions[id] = at(PADX + (i % cols) * COL, PADY + Math.floor(i / cols) * ROW);
  });
  return { edges: [], positions };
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

// Debate / adversarial: a moderator seats opponents in left/right pairs. Each
// debater exchanges edges with the moderator BOTH ways — moderator→debater
// dispatches the motion, debater→moderator returns the argument for judgment —
// and paired opponents rebut each other with bidirectional edges. That two-way
// exchange (not a one-shot handoff) plus the fan-in to the moderator is what
// makes this a real debate rather than a fan-out.
function debate(ids) {
  if (ids.length < 3) return chain(ids);
  const [moderator, ...players] = ids;
  const positions = { [moderator]: at(PADX + COL, PADY) };
  const edges = [];
  players.forEach((p, i) => {
    const side = i % 2;            // 0 = left, 1 = right
    const rowN = Math.floor(i / 2);
    positions[p] = at(PADX + side * 2 * COL, PADY + ROW + rowN * 140);
    edges.push(mk(moderator, p)); // dispatch the motion
    edges.push(mk(p, moderator)); // return the argument for the moderator to judge
    if (side === 1) {             // rebuttal between the two opponents, both ways
      const partner = players[i - 1];
      edges.push(mk(partner, p));
      edges.push(mk(p, partner));
    }
  });
  return { edges, positions };
}

// Reflective: agents work in generate → critique → improve cells, each of which
// loops back on itself (improve → generate) so the group actually iterates and
// repeats — the hallmark of reflection. Cells hand their refined output forward
// to the next cell, keeping one connected workflow instead of a single long
// chain closed by a token loop-back.
function reflective(ids) {
  const CELL = 3;
  const cells = [];
  for (let i = 0; i < ids.length; i += CELL) cells.push(ids.slice(i, i + CELL));
  // Fold a trailing singleton into the previous cell so no agent loops alone.
  if (cells.length > 1 && cells[cells.length - 1].length === 1) {
    cells[cells.length - 2].push(cells.pop()[0]);
  }
  const positions = {};
  const edges = [];
  cells.forEach((cell, ci) => {
    cell.forEach((id, ri) => {
      positions[id] = at(PADX + ci * COL, PADY + ri * ROW);
      const next = cell[(ri + 1) % cell.length]; // …→improve→(loop back to generate)
      if (next !== id) edges.push(mk(id, next));
    });
    const nextCell = cells[ci + 1];
    if (nextCell) edges.push(mk(cell[cell.length - 1], nextCell[0])); // hand refined work forward
  });
  return { edges, positions };
}

const BUILDERS = {
  orchestrator: (ids) => star(ids),
  router,
  fanout,
  hierarchical,
  pipeline: chain,
  reflective,
  // A parallel swarm has every agent answer independently and concurrently —
  // no coordinator, no reduce/synthesis node. Distinct from `fanout`, which
  // aggregates worker results.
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

/** Cyclic graphs replay this many times at most. The coordinator enforces the same limit. */
export const MAX_ROUNDS = 10;
export const clampRounds = (n) => Math.min(MAX_ROUNDS, Math.max(1, Number.isFinite(n) ? n : 1));

/**
 * Does the drawn graph contain a feedback loop? DFS back-edge over node ids.
 * A cyclic graph runs as bounded iteration on the coordinator, so the rounds
 * control is shown only when this is true. Robust to hand-drawn cycles.
 */
export function graphHasCycle(edges) {
  const succ = {};
  edges.forEach((e) => { (succ[e.from] = succ[e.from] || []).push(e.to); });
  const color = {}; // 1 = on stack, 2 = done
  let cyclic = false;
  const dfs = (u) => {
    color[u] = 1;
    for (const v of (succ[u] || [])) {
      if (color[v] === 1) { cyclic = true; return; }
      if (!color[v]) { dfs(v); if (cyclic) return; }
    }
    color[u] = 2;
  };
  const nodes = new Set();
  edges.forEach((e) => { nodes.add(e.from); nodes.add(e.to); });
  nodes.forEach((n) => { if (!color[n] && !cyclic) dfs(n); });
  return cyclic;
}
