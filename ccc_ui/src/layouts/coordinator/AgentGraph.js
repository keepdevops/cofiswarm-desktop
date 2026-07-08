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
// bow keeps opposing a→b / b→a edges from overlapping.
function edgePath(a, b) {
  const ca = nodeCenter(a), cb = nodeCenter(b);
  const s = borderPoint(ca, cb), e = borderPoint(cb, ca);
  const dx = e.x - s.x, dy = e.y - s.y;
  const len = Math.hypot(dx, dy) || 1;
  const off = Math.min(26, len * 0.12);
  const cx = (s.x + e.x) / 2 + (-dy / len) * off;
  const cy = (s.y + e.y) / 2 + (dx / len) * off;
  return `M ${s.x} ${s.y} Q ${cx} ${cy} ${e.x} ${e.y}`;
}

export default function AgentGraph({
  agents, edges, selectedId, onSelect, onMove, onDeleteEdge, onDeleteNode,
  addEdgeMode, pendingEdgeFrom, onNodeEdgeClick, onAreaClick, onConnect,
}) {
  const areaRef = useRef(null);
  const drag = useRef(null);
  const [, force] = useState(0);
  const [area, setArea] = useState({ w: 0, h: 0 });
  // Live drag-to-connect gesture: { from, x, y } where x/y track the cursor in
  // content coords for the preview line; null when not connecting.
  const [connecting, setConnecting] = useState(null);
  const byId = useMemo(() => Object.fromEntries(agents.map((a) => [a.id, a])), [agents]);

  // Content bounding box (from 0,0 to the far edge of the rightmost/lowest node).
  const content = useMemo(() => {
    let w = 0, h = 0;
    agents.forEach((a) => { w = Math.max(w, a.x + NODE_W); h = Math.max(h, a.y + NODE_H); });
    return { w: w + PAD, h: h + PAD };
  }, [agents]);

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

  // Map a screen point into content coordinates (undo centering, scroll, scale).
  const toContent = useCallback((clientX, clientY) => {
    const el = areaRef.current;
    const rect = el.getBoundingClientRect();
    return {
      x: (clientX - rect.left - offsetX + el.scrollLeft) / scale,
      y: (clientY - rect.top - offsetY + el.scrollTop) / scale,
    };
  }, [offsetX, offsetY, scale]);

  const onPointerDown = useCallback((e, agent) => {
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
  }, [addEdgeMode, onNodeEdgeClick, onSelect, toContent]);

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
    onMove(drag.current.id, Math.max(0, p.x - drag.current.dx), Math.max(0, p.y - drag.current.dy));
    force((n) => n + 1);
  }, [connecting, onMove, toContent]);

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
        <svg className="cf-graph-svg" width={content.w} height={content.h} aria-hidden="true">
          <defs>
            <marker id="cf-arrow" viewBox="0 0 10 10" refX="8.5" refY="5"
              markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="var(--cf-blue)" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const a = byId[edge.from], b = byId[edge.to];
            if (!a || !b) return null;
            return (
              <path
                key={edge.id}
                className="cf-edge"
                d={edgePath(a, b)}
                markerEnd="url(#cf-arrow)"
                onClick={(e) => { e.stopPropagation(); onDeleteEdge(edge.id); }}
              />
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
          return (
            <div
              key={agent.id}
              className={`cf-node${active ? ' cf-node--active' : ''}${linkSource ? ' cf-node--linking' : ''}`}
              style={{ left: agent.x, top: agent.y, width: NODE_W, height: NODE_H }}
              onPointerDown={(e) => onPointerDown(e, agent)}
              onClick={(e) => e.stopPropagation()}
            >
              {agent.name}
              {active && onDeleteNode && (
                <button
                  type="button"
                  className="cf-node__del"
                  title="Delete agent"
                  aria-label={`Remove ${agent.name} node`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); onDeleteNode(agent.id); }}
                >✕</button>
              )}
              <span
                className="cf-node__handle"
                title="Drag to another node to connect"
                onPointerDown={(e) => onHandleDown(e, agent)}
                onClick={(e) => e.stopPropagation()}
              />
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
