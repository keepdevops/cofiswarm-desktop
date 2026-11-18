// Geometry helpers for coordinatorTopology: place nodes on an elliptical arc
// around a hub so every hub→node edge is a clear spoke that never runs behind
// another node box. Pure functions; positions are node top-left corners.
import { NODE_W, NODE_H } from './coordinatorData';

const GAP = 36;        // minimum clear space between neighbouring boxes
const R_MIN = 160;     // smallest radius tried
const R_STEP = 10;
const R_MAX = 20000;   // hard stop so a bad input can never spin forever

const clear = (a, b) => Math.abs(a.x - b.x) >= NODE_W + GAP || Math.abs(a.y - b.y) >= NODE_H + GAP;

function allClear(boxes) {
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (!clear(boxes[i], boxes[j])) return false;
    }
  }
  return true;
}

const DEG_STEP = 0.5;

const onArc = (hub, r, aspect, deg) => ({
  x: Math.round(hub.x + r * Math.cos((deg * Math.PI) / 180)),
  y: Math.round(hub.y + r * aspect * Math.sin((deg * Math.PI) / 180)),
});

// Walk the arc from `fromDeg`, putting each node at the first angle where its
// box clears the previous one. Returns the angles, or null if they overrun `toDeg`.
function pack(hub, n, r, aspect, fromDeg, toDeg) {
  const degs = [fromDeg];
  for (let i = 1; i < n; i += 1) {
    let d = degs[i - 1];
    do { d += DEG_STEP; } while (d <= toDeg && !clear(onArc(hub, r, aspect, degs[i - 1]), onArc(hub, r, aspect, d)));
    if (d > toDeg) return null;
    degs.push(d);
  }
  return degs;
}

/**
 * Place `ids` on an elliptical arc centred on `hub` (top-left {x,y}) within
 * `fromDeg`..`toDeg` (0° = right, 90° = down). `aspect` is the vertical radius
 * as a fraction of the horizontal one. Nodes are packed as tightly as their
 * boxes allow (box height where the arc runs vertically, width where it runs
 * horizontally) and the group is centred on the arc; the radius grows until
 * that fits and nothing crowds the hub. Returns { id: {x, y} }.
 */
export function arcAround(hub, ids, fromDeg, toDeg, aspect) {
  const n = ids.length;
  for (let r = R_MIN; r <= R_MAX; r += R_STEP) {
    const degs = pack(hub, n, r, aspect, fromDeg, toDeg);
    if (!degs) continue;
    const shift = (toDeg - degs[n - 1]) / 2; // centre the packed group on the arc
    const pts = degs.map((d) => onArc(hub, r, aspect, d + shift));
    if (allClear([hub, ...pts])) return Object.fromEntries(ids.map((id, i) => [id, pts[i]]));
  }
  throw new Error(`arcAround: no clear radius for ${n} nodes up to ${R_MAX}px`);
}

/** Shift every position so the top-left-most node sits at (padX, padY). */
export function normalize(positions, padX, padY) {
  const all = Object.values(positions);
  const minX = Math.min(...all.map((p) => p.x));
  const minY = Math.min(...all.map((p) => p.y));
  return Object.fromEntries(Object.entries(positions)
    .map(([id, p]) => [id, { x: p.x - minX + padX, y: p.y - minY + padY }]));
}
