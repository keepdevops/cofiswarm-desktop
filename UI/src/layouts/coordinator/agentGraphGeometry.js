// Pure geometry for AgentGraph: fit-to-window, hit-testing, drag leash and
// edge paths. Split out of AgentGraph.js to keep it under the size limit;
// AgentGraph re-exports computeFit, nodeAt and clampToPack, so existing
// imports from './AgentGraph' keep working.
import { NODE_W, NODE_H } from './coordinatorData';

export const PAD = 30; // content padding around the node bounding box

// A reply preview under a node, in node units: a 22px line drawn at the label
// scale (multiply by it), plus 6 of padding and border and a 4 gap above it,
// which are plain CSS and shrink with the graph.
export const NOTE_LINE = 22;
export const NOTE_FRAME = 6;
export const NOTE_GAP = 4;
/** Height of a preview drawn at scale `s`, gap included, in node units. */
export const noteHeight = (s) => NOTE_GAP + NOTE_FRAME + NOTE_LINE * s;
// Screen pixels the fit keeps free under the graph for the bottom row's previews.
export const NOTE_RESERVE_PX = NOTE_LINE + NOTE_GAP + NOTE_FRAME;

/**
 * Scale for one node's reply preview: the readable `label` scale, reduced only
 * when that would reach a node below it. Previews are counter-scaled to stay
 * legible, but the gap between rows shrinks with the graph, so at 13 agents in a
 * short panel they used to cover the next row's names.
 */
export function noteScale(agents, id, label) {
  const me = agents.find((a) => a.id === id);
  if (!me) return label;
  const top = me.y + NODE_H;
  let free = Infinity;
  for (const b of agents) {
    if (b === me || b.y < top || Math.abs(b.x - me.x) >= NODE_W) continue;
    free = Math.min(free, b.y - top);
  }
  if (!Number.isFinite(free)) return label;
  return Math.max(0, Math.min(label, (free - NOTE_GAP - NOTE_FRAME) / NOTE_LINE));
}

/**
 * Shrink-to-fit transform for the graph: returns the uniform scale (never above
 * 1:1) that makes the `content` box fit inside the `area`, plus the offsets that
 * center it. `reserveBottomPx` keeps that many screen pixels free under it (for
 * reply previews, which do not shrink with the graph). Zero-sized inputs fall
 * back to an untransformed 1:1 view.
 */
export function computeFit(content, area, reserveBottomPx = 0) {
  const usableH = Math.max(1, area.h - reserveBottomPx);
  const scale = (content.w && content.h && area.w && area.h)
    ? Math.min(1, area.w / content.w, usableH / content.h)
    : 1;
  return {
    scale,
    offsetX: Math.max(0, (area.w - content.w * scale) / 2),
    offsetY: Math.max(0, (usableH - content.h * scale) / 2),
  };
}

/** The agent whose node box contains the content-space point, or undefined. */
export function nodeAt(agents, x, y) {
  return agents.find((a) => x >= a.x && x <= a.x + NODE_W && y >= a.y && y <= a.y + NODE_H);
}

/**
 * Gentle leash for a dragged node: it may stray at most one pack-extent (with a
 * node-sized floor) beyond the bounding box of the OTHER nodes on each axis, so
 * it can't be flung into empty space and shrink the whole graph to a dot. Pure;
 * returns the clamped {x, y} (top-left, node-space). No-op when it's the only node.
 */
export function clampToPack(agents, id, x, y) {
  const others = agents.filter((a) => (a.id ?? a.name) !== id);
  if (others.length === 0) return { x, y };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  others.forEach((a) => {
    minX = Math.min(minX, a.x); minY = Math.min(minY, a.y);
    maxX = Math.max(maxX, a.x + NODE_W); maxY = Math.max(maxY, a.y + NODE_H);
  });
  const leashX = Math.max(maxX - minX, NODE_W * 2);
  const leashY = Math.max(maxY - minY, NODE_H * 3);
  return {
    x: Math.min(Math.max(x, minX - leashX), maxX - NODE_W + leashX),
    y: Math.min(Math.max(y, minY - leashY), maxY - NODE_H + leashY),
  };
}

const nodeCenter = (a) => ({ x: a.x + NODE_W / 2, y: a.y + NODE_H / 2 });

// Point where the ray from center `c` toward `to` exits c's node rectangle.
function borderPoint(c, to) {
  const dx = to.x - c.x, dy = to.y - c.y;
  const tX = Math.abs(dx) < 1e-6 ? Infinity : (NODE_W / 2) / Math.abs(dx);
  const tY = Math.abs(dy) < 1e-6 ? Infinity : (NODE_H / 2) / Math.abs(dy);
  const t = Math.min(tX, tY);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

// Curved edge anchored to the node borders based on their relative positions,
// so the arrowhead always meets the target from the correct side (works for
// horizontal, vertical, diagonal and back-edges alike). The slight perpendicular
// bow keeps opposing a→b / b→a edges from overlapping. Returns both the SVG path
// and the curve midpoint (t=0.5) so the delete badge can sit on the line.
export function edgeGeom(a, b) {
  const ca = nodeCenter(a), cb = nodeCenter(b);
  const s = borderPoint(ca, cb), e = borderPoint(cb, ca);
  const dx = e.x - s.x, dy = e.y - s.y;
  const len = Math.hypot(dx, dy) || 1;
  const off = Math.min(26, len * 0.12);
  const cx = (s.x + e.x) / 2 + (-dy / len) * off;
  const cy = (s.y + e.y) / 2 + (dx / len) * off;
  const mid = { x: 0.25 * s.x + 0.5 * cx + 0.25 * e.x, y: 0.25 * s.y + 0.5 * cy + 0.25 * e.y };
  return { d: `M ${s.x} ${s.y} Q ${cx} ${cy} ${e.x} ${e.y}`, mid };
}
