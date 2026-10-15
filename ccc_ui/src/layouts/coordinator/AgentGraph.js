import React, { useRef, useState, useCallback, useEffect, useMemo } from 'react';
import { NODE_W, NODE_H } from './coordinatorData';

// Lightweight draggable execution graph. Nodes are absolutely-positioned
// blocks; edges are SVG paths between node anchors. The whole graph is laid out
// in a fixed content coordinate space, then uniformly scaled to fit the visible
// window so every node stays on screen regardless of roster size. No external
// flow library (xyflow is not a dependency).

const PAD = 30; // content padding around the node bounding box

/**
 * Shrink-to-fit transform for the graph: returns the uniform scale (never above
 * 1:1) that makes the `content` box fit inside the `area`, plus the offsets that
 * center it. Zero-sized inputs fall back to an untransformed 1:1 view.
 */
export function computeFit(content, area) {
  const scale = (content.w && content.h && area.w && area.h)
    ? Math.min(1, area.w / content.w, area.h / content.h)
    : 1;
  return {
    scale,
    offsetX: Math.max(0, (area.w - content.w * scale) / 2),
    offsetY: Math.max(0, (area.h - content.h * scale) / 2),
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
function edgeGeom(a, b) {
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

export default function AgentGraph({
  agents, edges, selectedId, onSelect, onMove, onDeleteEdge, onDeleteNode,
  addEdgeMode, pendingEdgeFrom, onNodeEdgeClick, onAreaClick, onConnect,
  readOnly = false, activeNames = [], edgeNotes = {}, nodeNotes = {},
}) {
  const areaRef = useRef(null);
  const drag = useRef(null);
  const [, force] = useState(0);
  const [area, setArea] = useState({ w: 0, h: 0 });
  // Live drag-to-connect gesture: { from, x, y } where x/y track the cursor in
  // content coords for the preview line; null when not connecting.
  const [connecting, setConnecting] = useState(null);
  const byId = useMemo(() => Object.fromEntries(agents.map((a) => [a.id, a])), [agents]);
  const speaking = useMemo(() => new Set(activeNames), [activeNames]);
  const dimIdle = speaking.size > 0;

  // Content bounding box anchored to the actual node extent (min→max, not 0→max)
  // and padded on all sides. `origin` is the top-left of that box in node-space;
  // nodes/edges render relative to it so the graph can grow — and be dragged —
  // symmetrically in every direction instead of hitting a hard 0,0 wall on the
  // left/top (which made leftward drags feel clamped vs. free rightward ones).
  const content = useMemo(() => {
    if (agents.length === 0) return { w: 0, h: 0, originX: 0, originY: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    agents.forEach((a) => {
      const x = Number.isFinite(a.x) ? a.x : 0;
      const y = Number.isFinite(a.y) ? a.y : 0;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + NODE_W); maxY = Math.max(maxY, y + NODE_H);
    });
    // Notes hang just under the node. The bottom pad has to include them or
    // the graph area's overflow:hidden clips the message.
    const noteExtra = Object.keys(nodeNotes).length ? 28 : 0;
    return {
      w: (maxX - minX) + PAD * 2, h: (maxY - minY) + PAD * 2 + noteExtra,
      originX: minX - PAD, originY: minY - PAD,
    };
  }, [agents, nodeNotes]);

  // Track the visible area so the graph can be scaled to fit it.
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return undefined;
    // Skip no-op updates: returning the previous state bails out of the re-render,
    // so a benign ResizeObserver fire (same dimensions) can't churn the scale/fit.
    const update = () => setArea((prev) => {
      const w = el.clientWidth, h = el.clientHeight;
      return prev.w === w && prev.h === h ? prev : { w, h };
    });
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    // Fallback for environments without ResizeObserver (e.g. jsdom).
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  // Shrink-to-fit: never enlarge past 1:1, but scale down so the full graph is
  // visible without scrolling.
  const { scale, offsetX, offsetY } = computeFit(content, area);
  // The canvas shrinks to fit. Counter-scale the message chip so the words
  // stay a readable size instead of collapsing with the nodes.
  const label = 1 / Math.max(scale, 0.2);
  const msgW = 168 * label;
  const msgH = 26 * label;

  // Map a screen point into node-space (undo centering, scroll, scale, origin).
  const toContent = useCallback((clientX, clientY) => {
    const el = areaRef.current;
    const rect = el.getBoundingClientRect();
    return {
      x: (clientX - rect.left - offsetX + el.scrollLeft) / scale + content.originX,
      y: (clientY - rect.top - offsetY + el.scrollTop) / scale + content.originY,
    };
  }, [offsetX, offsetY, scale, content.originX, content.originY]);

  const onPointerDown = useCallback((e, agent) => {
    if (readOnly) return;
    if (addEdgeMode) { onNodeEdgeClick(agent.id); return; }
    e.stopPropagation();
    onSelect(agent.id);
    const p = toContent(e.clientX, e.clientY);
    drag.current = { id: agent.id, dx: p.x - agent.x, dy: p.y - agent.y };
    // Pointer capture keeps drag events flowing if the cursor outruns the node;
    // it's a progressive enhancement (absent in jsdom), so feature-detect it.
    if (typeof e.target.setPointerCapture === 'function') {
      try {
        e.target.setPointerCapture(e.pointerId);
      } catch (err) {
        console.error('AgentGraph: setPointerCapture failed:', err);
      }
    }
  }, [readOnly, addEdgeMode, onNodeEdgeClick, onSelect, toContent]);

  // Start a drag-to-connect from a node's connection handle (bottom-center dot).
  const onHandleDown = useCallback((e, agent) => {
    e.stopPropagation();           // don't start a node move
    if (addEdgeMode) return;       // two-click mode owns clicks; skip drag-connect
    setConnecting({ from: agent.id, x: agent.x + NODE_W / 2, y: agent.y + NODE_H });
  }, [addEdgeMode]);

  const onPointerMove = useCallback((e) => {
    if (connecting) {
      const p = toContent(e.clientX, e.clientY);
      setConnecting((c) => (c ? { ...c, x: p.x, y: p.y } : c));
      return;
    }
    if (!drag.current) return;
    const p = toContent(e.clientX, e.clientY);
    // No 0,0 clamp — the padded min→max content box lets nodes move freely in
    // every direction (left/up included). A gentle pack leash keeps a node from
    // being flung so far it shrinks the whole graph to a dot.
    const c = clampToPack(agents, drag.current.id, p.x - drag.current.dx, p.y - drag.current.dy);
    onMove(drag.current.id, c.x, c.y);
    force((n) => n + 1);
  }, [connecting, agents, onMove, toContent]);

  // Delete key removes the selected node (ignored while typing in a field).
  useEffect(() => {
    if (!selectedId || !onDeleteNode) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Delete') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      onDeleteNode(selectedId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, onDeleteNode]);

  const onPointerUp = useCallback((e) => {
    if (connecting) {
      const p = toContent(e.clientX, e.clientY);
      const target = nodeAt(agents, p.x, p.y);
      if (target && target.id !== connecting.from) onConnect?.(connecting.from, target.id);
      setConnecting(null);
      return;
    }
    drag.current = null;
  }, [connecting, agents, onConnect, toContent]);

  return (
    <div
      ref={areaRef}
      className={`cf-graph-area${addEdgeMode ? ' cf-graph-area--linking' : ''}`}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={onAreaClick || (() => onSelect(null))}
    >
      <div
        className="cf-graph-canvas"
        style={{
          position: 'absolute', left: offsetX, top: offsetY,
          width: content.w, height: content.h,
          transform: `scale(${scale})`, transformOrigin: 'top left',
        }}
      >
        <svg className="cf-graph-svg" width={content.w} height={content.h}
          viewBox={`${content.originX} ${content.originY} ${content.w} ${content.h}`} aria-hidden="true">
          <defs>
            <marker id="cf-arrow" viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="12" markerHeight="12" orient="auto">
              <path d="M0 0 L10 5 L0 10 z" fill="var(--cf-blue)" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const a = byId[edge.from], b = byId[edge.to];
            if (!a || !b) return null;
            const { d, mid } = edgeGeom(a, b);
            const note = edgeNotes[edge.id];
            const hotEdge = !!note?.hot;
            return (
              <g key={edge.id} className="cf-edge-group">
                <path
                  className={`cf-edge${hotEdge ? ' cf-edge--hot' : ''}${dimIdle && !hotEdge ? ' cf-edge--dim' : ''}`}
                  d={d}
                  markerEnd="url(#cf-arrow)"
                  onClick={(e) => { e.stopPropagation(); if (!readOnly) onDeleteEdge?.(edge.id); }}
                />
                {note?.text && (
                  <foreignObject x={mid.x - msgW / 2} y={mid.y - msgH - 6} width={msgW} height={msgH} className="cf-edge__msgwrap">
                    <div
                      className={`cf-edge__msg${hotEdge ? ' cf-edge__msg--hot' : ''}`}
                      title={note.text}
                      style={{ fontSize: 13 * label, lineHeight: `${msgH}px`, height: msgH }}
                    >{note.text}</div>
                  </foreignObject>
                )}
                {/* Hover-revealed delete badge sitting on the edge midpoint. */}
                {!readOnly && (
                <foreignObject x={mid.x - 10} y={mid.y - 10} width="20" height="20"
                  className="cf-edge__delwrap">
                  <button
                    type="button"
                    className="cf-edge__del"
                    title="Delete edge"
                    aria-label={`Delete edge from ${a.name} to ${b.name}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); onDeleteEdge(edge.id); }}
                  >✕</button>
                </foreignObject>
                )}
              </g>
            );
          })}
          {connecting && byId[connecting.from] && (
            <path
              className="cf-edge cf-edge--preview"
              d={`M ${byId[connecting.from].x + NODE_W / 2} ${byId[connecting.from].y + NODE_H} L ${connecting.x} ${connecting.y}`}
            />
          )}
        </svg>

        {agents.map((agent) => {
          const active = selectedId === agent.id;
          const linkSource = pendingEdgeFrom === agent.id || connecting?.from === agent.id;
          const hot = speaking.has(agent.name) || speaking.has(agent.id);
          return (
            <div
              key={agent.id}
              className={`cf-node${active ? ' cf-node--active' : ''}${hot ? ' cf-node--speaking' : ''}${dimIdle && !hot ? ' cf-node--dim' : ''}${linkSource ? ' cf-node--linking' : ''}`}
              style={{ left: (Number.isFinite(agent.x) ? agent.x : 0) - content.originX, top: (Number.isFinite(agent.y) ? agent.y : 0) - content.originY, width: NODE_W, height: NODE_H }}
              onPointerDown={(e) => onPointerDown(e, agent)}
              onClick={(e) => e.stopPropagation()}
            >
              {agent.name}
              {nodeNotes[agent.id] && (
                <span
                  className="cf-node__note"
                  title={nodeNotes[agent.id]}
                  style={{
                    fontSize: 13 * label,
                    lineHeight: `${22 * label}px`,
                    width: 220 * label,
                    left: '50%',
                    right: 'auto',
                    transform: 'translateX(-50%)',
                  }}
                >{nodeNotes[agent.id]}</span>
              )}
              {active && !readOnly && onDeleteNode && (
                <button
                  type="button"
                  className="cf-node__del"
                  title="Delete agent"
                  aria-label={`Remove ${agent.name} node`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); onDeleteNode(agent.id); }}
                >✕</button>
              )}
              {!readOnly && (
              <span
                className="cf-node__handle"
                title="Drag to another node to connect"
                onPointerDown={(e) => onHandleDown(e, agent)}
                onClick={(e) => e.stopPropagation()}
              />
              )}
            </div>
          );
        })}
      </div>

      {agents.length === 0 && (
        <p className="cf-graph-empty">No agents yet — use “+ Add Node”.</p>
      )}
    </div>
  );
}
