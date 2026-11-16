// Derives the default relationship graph (edges + a readable node layout) for a
// coordination pattern over whatever agents are in the roster. The wizard
// offers a richer taxonomy than the 4 backend modes, so each pattern gets a
// topology that communicates how its agents actually collaborate. Users can
// still draw/delete edges on top; this is only the starting point + Reset target.

import { arcAround, normalize } from './topologyArc';

const COL = 240;   // horizontal step between columns
const ROW = 150;   // vertical step between rows
const PADX = 40;
const PADY = 40;

const mk = (from, to) => ({ id: `t:${from}->${to}`, from, to });
const at = (x, y) => ({ x, y });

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

// Hub-and-spoke: workers sit on an arc under the root, so every root→worker
// edge is a clear spoke. A grid made the lines to lower rows run behind the
// first row, which read as a chain that isn't there.
function star(ids) {
  const [root, ...workers] = ids;
  const hub = at(0, 0);
  const positions = normalize(
    { [root]: hub, ...arcAround(hub, workers, 0, 180, 0.55) }, PADX, PADY);
  return { edges: workers.map((w) => mk(root, w)), positions };
}

// Router: a single classifier (first agent) routes each request to exactly one
// candidate. The classifier is the sole source — it gets one edge to every
// other agent, and candidates never hand off to each other (in-degree 1,
// out-degree 0 for every candidate). Candidates sit on an arc to the right of
// the classifier so each route is a clear spoke, never drawn behind another
// candidate.
function router(ids) {
  const [classifier, ...candidates] = ids;
  const hub = at(0, 0);
  const positions = normalize(
    { [classifier]: hub, ...arcAround(hub, candidates, -90, 90, 0.6) }, PADX, PADY);
  const edges = candidates.map((c) => mk(classifier, c));
  return { edges, positions };
}

// Horizontal distance a hub needs from a column of nodes spread `reach` px above
// and below it, so its spokes meet each target from the side instead of
// clipping the neighbouring box on the way in (≈ 1.5 × reach, never < COL).
const spokeDistance = (reach) => Math.max(COL, Math.ceil(reach * 1.5));

function fanout(ids) {
  if (ids.length < 3) return chain(ids);
  const source = ids[0], reducer = ids[ids.length - 1];
  const workers = ids.slice(1, -1);
  const STEP = 120;
  const reach = ((workers.length - 1) * STEP) / 2;
  const dist = spokeDistance(reach);
  const positions = {};
  const midY = PADY + reach;
  positions[source] = at(PADX, midY);
  positions[reducer] = at(PADX + 2 * dist, midY);
  const edges = [];
  workers.forEach((w, i) => {
    positions[w] = at(PADX + dist, PADY + i * STEP);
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

// Root over up to 3 managers over leaves. Leaves sit in ONE row, grouped by
// manager, with each manager centred over its own group — so no manager→leaf
// edge runs behind another leaf (stacking leaves in columns did exactly that).
function hierarchical(ids) {
  if (ids.length <= 3) return star(ids);
  const [root, ...rest] = ids;
  const m = Math.min(3, rest.length);
  const managers = rest.slice(0, m);
  const leaves = rest.slice(m);
  const positions = {};
  const edges = managers.map((mgr) => mk(root, mgr));
  let col = 0;
  managers.forEach((mgr, j) => {
    const group = leaves.filter((_, k) => k % m === j);
    const width = Math.max(1, group.length);
    positions[mgr] = at(PADX + (col + (width - 1) / 2) * COL, PADY + ROW);
    group.forEach((leaf, i) => { positions[leaf] = at(PADX + (col + i) * COL, PADY + 2 * ROW + 40); });
    col += width;
  });
  leaves.forEach((leaf, k) => edges.push(mk(managers[k % m], leaf)));
  positions[root] = at((positions[managers[0]].x + positions[managers[m - 1]].x) / 2, PADY);
  return { edges, positions };
}

// Debate / adversarial: a moderator seats opponents in left/right pairs. Each
// debater exchanges edges with the moderator BOTH ways — moderator→debater
// dispatches the motion, debater→moderator returns the argument for judgment —
// and paired opponents rebut each other with bidirectional edges. That two-way
// exchange (not a one-shot handoff) plus the fan-in to the moderator is what
// makes this a real debate rather than a fan-out.
//
// Layout: the moderator sits between the two columns at mid height, in a row of
// its own, so the horizontal rebuttal edges never cross it and its spokes reach
// upper and lower debaters alike without clipping the boxes in between.
function debate(ids) {
  if (ids.length < 3) return chain(ids);
  const [moderator, ...players] = ids;
  const STEP = 140;
  const rows = Math.ceil(players.length / 2);
  const above = Math.floor(rows / 2);            // player rows above the moderator
  const dist = spokeDistance(Math.max(above, rows - above) * STEP);
  const positions = { [moderator]: at(PADX + dist, PADY + above * STEP) };
  const edges = [];
  players.forEach((p, i) => {
    const side = i % 2;            // 0 = left, 1 = right
    const rowN = Math.floor(i / 2);
    const slot = rowN < above ? rowN : rowN + 1; // skip the moderator's row
    positions[p] = at(PADX + side * 2 * dist, PADY + slot * STEP);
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
//
// Each cell is drawn as a ring (triangle / square) so its loop-back edge is a
// visible side, not a line through the middle agent. Cells run in rows of
// CELLS_PER_ROW, serpentine, mirrored on odd rows so every hand-off leaves from
// the side facing the next cell.
const CELLS_PER_ROW = 3;
const CELL_SLOTS = { // local [x, y] per member, hand-off exits on the right
  2: [[0, 0], [COL, 0]],
  3: [[COL / 2, 0], [0, ROW], [COL, ROW]],
  4: [[0, 0], [0, ROW], [COL, ROW], [COL, 0]],
};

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
    const row = Math.floor(ci / CELLS_PER_ROW);
    const flip = row % 2 === 1;
    const slot = flip ? CELLS_PER_ROW - 1 - (ci % CELLS_PER_ROW) : ci % CELLS_PER_ROW;
    const slots = CELL_SLOTS[cell.length];
    if (!slots) throw new Error(`reflective: unexpected cell size ${cell.length}`);
    cell.forEach((id, ri) => {
      const [lx, ly] = slots[ri];
      positions[id] = at(PADX + slot * 2 * COL + (flip ? COL - lx : lx), PADY + row * (2 * ROW + 80) + ly);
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
