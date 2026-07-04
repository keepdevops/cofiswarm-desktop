import React, { useState, useCallback, useRef } from 'react';
import AgentGraph from './AgentGraph';
import EditAgentModal from './EditAgentModal';

let seq = 100;
const nextId = () => `n${seq++}`;

/**
 * Step 2 — "Configure Agents". Left: synced roster list with edit/delete.
 * Right: the draggable execution graph with add-node / add-edge / reset. Owns
 * the transient interaction state (selection, edge-linking, edit draft); the
 * agents + edges themselves live in the parent so the Workspace can read them.
 */
export default function ConfigureAgents({
  patternName, agents, edges, setAgents, setEdges, onBack, onLaunch,
  models, launching = false, deployStatus = 'idle', deployMsg = '',
  caption = '', onResetGraph,
}) {
  const [selectedId, setSelectedId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [addEdgeMode, setAddEdgeMode] = useState(false);
  // The pending edge source is mirrored in a ref so the click handler reads the
  // latest value synchronously; the state copy only drives the node highlight.
  const [pendingEdgeFrom, setPendingEdgeFrom] = useState(null);
  const pendingRef = useRef(null);
  const setPending = useCallback((id) => { pendingRef.current = id; setPendingEdgeFrom(id); }, []);

  const moveNode = useCallback((id, x, y) => {
    setAgents((list) => list.map((a) => (a.id === id ? { ...a, x, y } : a)));
  }, [setAgents]);

  const deleteAgent = useCallback((id) => {
    setAgents((list) => list.filter((a) => a.id !== id));
    setEdges((list) => list.filter((e) => e.from !== id && e.to !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  }, [setAgents, setEdges]);

  const addNode = useCallback(() => {
    const id = nextId();
    setAgents((list) => [...list, {
      id, name: `Agent ${list.length + 1}`, model: 'claude-3-5-sonnet',
      role: 'New agent role', backend: 'mlx',
      x: 60 + (list.length % 4) * 260, y: 40 + Math.floor(list.length / 4) * 190,
    }]);
    setSelectedId(id);
  }, [setAgents]);

  const deleteEdge = useCallback((id) => {
    setEdges((list) => list.filter((e) => e.id !== id));
  }, [setEdges]);

  // Two-click edge creation: the first node picked is the source, the second
  // completes the edge. Stays in add-edge mode afterward so edges can be
  // chained. Reads the source from the ref to avoid a stale closure. Self-loops
  // and duplicates are rejected.
  const onNodeEdgeClick = useCallback((id) => {
    const from = pendingRef.current;
    if (!from) { setPending(id); return; }
    if (from !== id) {
      setEdges((list) => (
        list.some((e) => e.from === from && e.to === id)
          ? list
          : [...list, { id: `e${seq++}`, from, to: id }]
      ));
    }
    setPending(null);
  }, [setEdges, setPending]);

  const toggleAddEdge = useCallback(() => {
    setAddEdgeMode((v) => !v);
    setPending(null);
  }, [setPending]);

  // Clicking empty canvas cancels an in-progress link (and clears selection).
  const onAreaClick = useCallback(() => {
    setPending(null);
    setSelectedId(null);
  }, [setPending]);

  // Reset re-applies the selected pattern's relationship graph (edges + layout)
  // over the current roster, discarding manual edits — see CoordinatorLayout.
  const resetGraph = useCallback(() => {
    onResetGraph?.();
    setSelectedId(null);
    setAddEdgeMode(false);
    setPending(null);
  }, [onResetGraph, setPending]);

  const saveAgent = useCallback((draft) => {
    setAgents((list) => list.map((a) => (a.id === draft.id ? draft : a)));
    setEditing(null);
  }, [setAgents]);

  return (
    <div className="cf-screen cf-configure">
      <div className="cf-configure__top">
        <div>
          <h1 className="cf-configure__title">
            Configure Agents <span className="cf-pill">{patternName}</span>
          </h1>
          <p className="cf-configure__sub">
            {caption
              ? `${caption} Add, edit, and draw relationships to customize.`
              : 'Add, edit, delete, and connect agents. The graph shows execution flow.'}
          </p>
        </div>
        <div className="cf-configure__actions">
          <button type="button" className="cf-btn cf-btn--ghost" onClick={onBack}>
            <span aria-hidden="true">‹</span> Back to Patterns
          </button>
          <button type="button" className="cf-btn cf-btn--light" onClick={onLaunch}
            disabled={launching || agents.length === 0}>
            {launching || deployStatus === 'deploying'
              ? 'Launching…'
              : <>Launch Workspace <span aria-hidden="true">→</span></>}
          </button>
        </div>
      </div>

      {(launching || deployMsg) && (
        <p className={`cf-deploy-status${deployStatus === 'error' ? ' cf-deploy-status--error' : ''}`}>
          {deployStatus === 'error'
            ? `Launch error: ${deployMsg}`
            : deployMsg || 'Configuring the swarm…'}
        </p>
      )}

      <div className="cf-configure__grid">
        <aside className="cf-roster">
          <div className="cf-roster__head">
            <h2 className="cf-roster__title">Agents in Workflow</h2>
            <span className="cf-roster__synced">Synced with graph</span>
          </div>
          <ul className="cf-roster__list">
            {agents.map((a) => (
              <li key={a.id} className="cf-roster__item">
                <div className="cf-roster__meta">
                  <span className="cf-roster__name">{a.name}</span>
                  <span className="cf-roster__model">{a.model}</span>
                </div>
                <div className="cf-roster__btns">
                  <button type="button" className="cf-link" onClick={() => setEditing(a)}>
                    ✎ Edit
                  </button>
                  <button type="button" className="cf-trash" aria-label={`Delete ${a.name}`}
                    onClick={() => deleteAgent(a.id)}>🗑</button>
                </div>
              </li>
            ))}
          </ul>
          <p className="cf-roster__hint">
            ⓘ Add / delete nodes from the graph on the right. List stays in sync.
          </p>
        </aside>

        <section className="cf-graph">
          <div className="cf-graph__head">
            <h2 className="cf-graph__title">🕸 Agent Execution Graph</h2>
            <div className="cf-graph__tools">
              <button type="button"
                className={`cf-btn cf-btn--ghost cf-btn--sm${addEdgeMode ? ' cf-btn--on' : ''}`}
                onClick={toggleAddEdge}>🔗 Add Edge</button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={addNode}>
                + Add Node</button>
              <button type="button" className="cf-btn cf-btn--warn cf-btn--sm" onClick={resetGraph}
                title="Re-apply the pattern's default relationships">
                ↺ Reset to Pattern</button>
            </div>
          </div>
          <AgentGraph
            agents={agents} edges={edges} selectedId={selectedId}
            onSelect={setSelectedId} onMove={moveNode} onDeleteEdge={deleteEdge}
            addEdgeMode={addEdgeMode} pendingEdgeFrom={pendingEdgeFrom}
            onNodeEdgeClick={onNodeEdgeClick} onAreaClick={onAreaClick}
          />
          <p className="cf-graph__legend">
            Drag nodes • Select node to show delete button • Click edge to delete it • Use “Add Edge” mode
          </p>
        </section>
      </div>

      <EditAgentModal agent={editing} models={models} onSave={saveAgent} onCancel={() => setEditing(null)} />
    </div>
  );
}
