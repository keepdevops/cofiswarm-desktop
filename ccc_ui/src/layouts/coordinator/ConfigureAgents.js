import React, { useState, useCallback, useRef, useMemo } from 'react';
import AgentGraph from './AgentGraph';
import EditAgentModal from './EditAgentModal';
import ResizableColumns from './ResizableColumns';
import RiskAdvisor from './RiskAdvisor';
import CoordinatorMemoryPanel from './CoordinatorMemoryPanel';
import DeployProgress from './DeployProgress';
import GraphPresetBar from './GraphPresetBar';
import { shortModel } from './coordinatorData';
import { unreachableInGraph } from './routingNotes';
import { useAllowListGap } from './useAllowListGap';

let seq = 100;
const nextId = () => `n${seq++}`;

/**
 * Step 2 — "Configure Agents". Left: synced roster list with edit/delete.
 * Right: the draggable execution graph with add-node / add-edge / reset. Owns
 * the transient interaction state (selection, edge-linking, edit draft); the
 * agents + edges themselves live in the parent so the Workspace can read them.
 */
export default function ConfigureAgents({
  patternName, patternId = null, online = true,
  agents, edges, setAgents, setEdges, onBack, onLaunch,
  models, launching = false, deployStatus = 'idle', deployMsg = '',
  launchError = null, caption = '', onResetGraph, onRestoreDefaults,
  risk = null, autotune = null, tunedPlan = null, onAutotune, kvReadings = [],
  showRounds = false, rounds = 2, onRoundsChange,
  savedGraphs = [], loadedGraphName = null, onSaveGraph, onLoadGraph,
  fetchAllowList,
}) {
  const [selectedId, setSelectedId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [addEdgeMode, setAddEdgeMode] = useState(false);
  // The pending edge source is mirrored in a ref so the click handler reads the
  // latest value synchronously; the state copy only drives the node highlight.
  const [pendingEdgeFrom, setPendingEdgeFrom] = useState(null);
  const pendingRef = useRef(null);
  const setPending = useCallback((id) => { pendingRef.current = id; setPendingEdgeFrom(id); }, []);

  // Agents that no edge connects → deployed but never invoked. Recomputed as the
  // roster/graph change, so an agent added here (which starts edge-less) is
  // flagged the moment it appears. An edge-less graph (flat/swarm) is a
  // broadcast — every agent runs — so nothing is flagged (helper returns []).
  const unreachableIds = useMemo(
    () => new Set(unreachableInGraph(agents, edges).map((a) => a.id)),
    [agents, edges],
  );
  // Agents the LIVE base-mode allow-list would drop (cascade/pipeline ship a
  // curated subset). Distinct from edge-unreachable: Launch reconciles this list
  // to the full roster, so it's an informational "current config" warning that
  // clears after launch — hence softer copy than the no-edge case.
  const { excludedIds } = useAllowListGap(patternId, agents, online, fetchAllowList);

  const moveNode = useCallback((id, x, y) => {
    setAgents((list) => list.map((a) => (a.id === id ? { ...a, x, y } : a)));
  }, [setAgents]);

  const deleteAgent = useCallback((id) => {
    setAgents((list) => list.filter((a) => a.id !== id));
    setEdges((list) => list.filter((e) => e.from !== id && e.to !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  }, [setAgents, setEdges]);

  // Add an agent, then open the editor so it can be named/modelled immediately
  // rather than left as a placeholder.
  const addNode = useCallback(() => {
    const id = nextId();
    // Seed from the first catalogue entry so a new agent starts on a real local
    // model (absolute path + its backend) rather than an unresolvable placeholder.
    const first = models?.[0];
    const firstModel = (first && typeof first === 'object') ? (first.path || first.name) : first;
    const firstBackend = (first && typeof first === 'object') ? first.backend : null;
    const agent = {
      id, name: `Agent ${agents.length + 1}`, model: firstModel || '',
      role: 'New agent role', backend: firstBackend || 'mlx',
      x: 60 + (agents.length % 4) * 260, y: 40 + Math.floor(agents.length / 4) * 190,
    };
    setAgents((list) => [...list, agent]);
    setSelectedId(id);
    setEditing(agent);
  }, [setAgents, agents.length, models]);

  const deleteEdge = useCallback((id) => {
    setEdges((list) => list.filter((e) => e.id !== id));
  }, [setEdges]);

  // Add a directed edge, rejecting self-loops and duplicates. Shared by the
  // two-click Add Edge mode and drag-to-connect.
  const connect = useCallback((from, to) => {
    if (!from || !to || from === to) return;
    setEdges((list) => (
      list.some((e) => e.from === from && e.to === to)
        ? list
        : [...list, { id: `e${seq++}`, from, to }]
    ));
  }, [setEdges]);

  // Two-click edge creation: the first node picked is the source, the second
  // completes the edge. Stays in add-edge mode afterward so edges can be
  // chained. Reads the source from the ref to avoid a stale closure.
  const onNodeEdgeClick = useCallback((id) => {
    const from = pendingRef.current;
    if (!from) { setPending(id); return; }
    connect(from, id);
    setPending(null);
  }, [connect, setPending]);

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

  // Restore the default roster + relationships, discarding all edits.
  const restoreDefaults = useCallback(() => {
    onRestoreDefaults?.();
    setSelectedId(null);
    setAddEdgeMode(false);
    setPending(null);
  }, [onRestoreDefaults, setPending]);

  const saveAgent = useCallback((draft) => {
    setAgents((list) => list.map((a) => (a.id === draft.id ? draft : a)));
    setEditing(null);
  }, [setAgents]);

  return (
    <div className="cf-screen cf-configure">
      <div className="cf-configure__top">
        <h1 className="cf-configure__title">
          Configure Agents <span className="cf-pill">{patternName}</span>
        </h1>
        <div className="cf-configure__actions">
          <button type="button" className="cf-btn cf-btn--ghost" onClick={onBack}>
            <span aria-hidden="true">←</span> Choose Coordinator
          </button>
          <button type="button" className="cf-btn cf-btn--light" onClick={onLaunch}
            disabled={launching || agents.length === 0}>
            {launching || deployStatus === 'deploying'
              ? 'Launching…'
              : <>Workspace Prompt <span aria-hidden="true">→</span></>}
          </button>
        </div>
      </div>
      <p className="cf-configure__sub">
        {caption
          ? `${caption} Add, edit, and draw relationships to customize.`
          : 'Add, edit, delete, and connect agents. The graph shows execution flow.'}
      </p>

      {(launching || deployMsg) && (
        deployStatus === 'error'
          ? <p className="cf-deploy-status cf-deploy-status--error">Launch error: {deployMsg}</p>
          : <DeployProgress label="Starting servers…" />
      )}
      {/* Fallback for launch failures not reflected in deployStatus (e.g. the
          coordinator-readiness path) so the error is never silently dropped. */}
      {launchError && deployStatus !== 'error' && !launching && (
        <p className="cf-deploy-status cf-deploy-status--error">Launch error: {launchError}</p>
      )}

      <RiskAdvisor risk={risk} autotune={autotune} tunedPlan={tunedPlan}
        onAutotune={onAutotune} onRestore={onRestoreDefaults} />

      <CoordinatorMemoryPanel risk={risk} kvReadings={kvReadings} />

      <ResizableColumns
        left={(
        <aside className="cf-roster">
          <div className="cf-roster__head">
            <h2 className="cf-roster__title">Agents in Workspace</h2>
            <span className="cf-roster__synced">Synced with graph</span>
          </div>
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm cf-roster__add"
            onClick={addNode}>+ Add Agent</button>
          <ul className="cf-roster__list">
            {agents.map((a) => {
              const unreachable = unreachableIds.has(a.id);
              const excluded = !unreachable && excludedIds.has(a.id);
              return (
              <li key={a.id}
                className={`cf-roster__item${unreachable || excluded ? ' cf-roster__item--unreachable' : ''}`}>
                <div className="cf-roster__meta">
                  <span className="cf-roster__name">{a.name}</span>
                  <span className="cf-roster__model" title={a.model}>{shortModel(a.model) || a.model}</span>
                  {unreachable && (
                    <span className="cf-roster__warn" role="alert"
                      title="No edge connects this agent, so the coordinator never invokes it. Draw an edge to it on the graph, or remove it.">
                      ⚠ no inbound edge — won’t run
                    </span>
                  )}
                  {excluded && (
                    <span className="cf-roster__note"
                      title="This agent isn't in the live mode's allow-list, so the current coordinator would skip it. Launch reconciles the list to your full roster, so this clears on deploy.">
                      ⓘ not in live allow-list — Launch will include it
                    </span>
                  )}
                </div>
                <div className="cf-roster__btns">
                  {unreachable && (
                    <button type="button" className="cf-link" title="Draw an edge to this agent"
                      onClick={() => { setSelectedId(a.id); setAddEdgeMode(true); }}>
                      ⚡ Wire
                    </button>
                  )}
                  <button type="button" className="cf-link" onClick={() => setEditing(a)}>
                    ✎ Edit
                  </button>
                  <button type="button" className="cf-trash" aria-label={`Delete ${a.name}`}
                    onClick={() => deleteAgent(a.id)}>🗑</button>
                </div>
              </li>
              );
            })}
          </ul>
          <p className="cf-roster__hint">
            ⓘ Add agents here or from the graph on the right — the list and graph stay in sync.
          </p>
        </aside>
        )}
        right={(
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
                title="Re-apply the pattern's default relationships over the current agents">
                ↺ Reset to Pattern</button>
              <button type="button" className="cf-btn cf-btn--warn cf-btn--sm" onClick={restoreDefaults}
                title="Restore the default agents and relationships, discarding all changes">
                ⤺ Restore Defaults</button>
              {showRounds && (
                <label className="cf-rounds" title="Bounded-iteration rounds for this cyclic graph (feedback loops replay this many times)">
                  ↻ Rounds
                  <input type="number" min="1" max="10" className="cf-rounds__input"
                    value={rounds}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      onRoundsChange?.(Number.isFinite(v) && v >= 1 ? v : 1);
                    }} />
                </label>
              )}
            </div>
          </div>
          {onSaveGraph && (
            <GraphPresetBar
              savedGraphs={savedGraphs} loadedGraphName={loadedGraphName}
              onSaveGraph={onSaveGraph} onLoadGraph={onLoadGraph}
            />
          )}
          <AgentGraph
            agents={agents} edges={edges} selectedId={selectedId}
            onSelect={setSelectedId} onMove={moveNode} onDeleteEdge={deleteEdge}
            addEdgeMode={addEdgeMode} pendingEdgeFrom={pendingEdgeFrom}
            onNodeEdgeClick={onNodeEdgeClick} onAreaClick={onAreaClick}
            onConnect={connect} onDeleteNode={deleteAgent}
          />
          {addEdgeMode ? (
            <p className="cf-graph__hint">
              {pendingEdgeFrom
                ? 'Click a target node to connect · click empty space to cancel'
                : 'Click a source node to start an edge'}
            </p>
          ) : (
            <p className="cf-graph__legend">
              Drag nodes to move • Drag a node’s ○ handle onto another to connect • Select a node then ✕ (or Delete) to remove it • Hover an edge and click its ✕ (or click the edge) to delete it
            </p>
          )}
        </section>
        )}
      />

      <EditAgentModal agent={editing} models={models} onSave={saveAgent} onCancel={() => setEditing(null)} />
    </div>
  );
}
