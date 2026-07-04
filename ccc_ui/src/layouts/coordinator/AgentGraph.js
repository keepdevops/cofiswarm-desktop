import React, { useRef, useState, useCallback } from 'react';
import { NODE_W, NODE_H } from './coordinatorData';

// Lightweight draggable execution graph. Nodes are absolutely-positioned
// blocks; edges are SVG paths drawn between node anchor points. No external
// flow library (xyflow is not a dependency) — pointer events handle dragging,
// selection, and edge creation.

function edgePath(a, b) {
  const x1 = a.x + NODE_W / 2, y1 = a.y + NODE_H;
  const x2 = b.x + NODE_W / 2, y2 = b.y;
  const my = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
}

export default function AgentGraph({
  agents, edges, selectedId, onSelect, onMove, onDeleteEdge,
  addEdgeMode, pendingEdgeFrom, onNodeEdgeClick, onAreaClick,
}) {
  const areaRef = useRef(null);
  const drag = useRef(null);
  const [, force] = useState(0);
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));

  const onPointerDown = useCallback((e, agent) => {
    if (addEdgeMode) { onNodeEdgeClick(agent.id); return; }
    e.stopPropagation();
    onSelect(agent.id);
    const el = areaRef.current;
    const rect = el.getBoundingClientRect();
    drag.current = {
      id: agent.id,
      dx: e.clientX - rect.left + el.scrollLeft - agent.x,
      dy: e.clientY - rect.top + el.scrollTop - agent.y,
    };
    try {
      e.target.setPointerCapture(e.pointerId);
    } catch (err) {
      console.error('AgentGraph: setPointerCapture failed:', err);
    }
  }, [addEdgeMode, onNodeEdgeClick, onSelect]);

  const onPointerMove = useCallback((e) => {
    if (!drag.current) return;
    const el = areaRef.current;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left + el.scrollLeft - drag.current.dx);
    const y = Math.max(0, e.clientY - rect.top + el.scrollTop - drag.current.dy);
    onMove(drag.current.id, x, y);
    force((n) => n + 1);
  }, [onMove]);

  const onPointerUp = useCallback(() => { drag.current = null; }, []);

  return (
    <div
      ref={areaRef}
      className={`cf-graph-area${addEdgeMode ? ' cf-graph-area--linking' : ''}`}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={onAreaClick || (() => onSelect(null))}
    >
      <svg className="cf-graph-svg" aria-hidden="true">
        <defs>
          <marker id="cf-arrow" viewBox="0 0 10 10" refX="9" refY="5"
            markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill="var(--color-text-muted)" />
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
      </svg>

      {agents.map((agent) => {
        const active = selectedId === agent.id;
        const linkSource = pendingEdgeFrom === agent.id;
        return (
          <div
            key={agent.id}
            className={`cf-node${active ? ' cf-node--active' : ''}${linkSource ? ' cf-node--linking' : ''}`}
            style={{ left: agent.x, top: agent.y, width: NODE_W, height: NODE_H }}
            onPointerDown={(e) => onPointerDown(e, agent)}
            onClick={(e) => e.stopPropagation()}
          >
            {agent.name}
          </div>
        );
      })}

      {agents.length === 0 && (
        <p className="cf-graph-empty">No agents yet — use “+ Add Node”.</p>
      )}

      {addEdgeMode && (
        <div className="cf-link-hint">
          {pendingEdgeFrom
            ? 'Click a target node to connect · click empty space to cancel'
            : 'Click a source node to start an edge'}
        </div>
      )}
    </div>
  );
}
