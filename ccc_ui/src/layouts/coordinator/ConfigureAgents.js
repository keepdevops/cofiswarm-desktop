import React, { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import AgentGraph from './AgentGraph';
import EditAgentModal from './EditAgentModal';
import ResizableColumns from './ResizableColumns';
import ResizableGraph from './ResizableGraph';
import RiskAdvisor from './RiskAdvisor';
import CoordinatorMemoryPanel from './CoordinatorMemoryPanel';
import DeployProgress from './DeployProgress';
import GraphPresetBar from './GraphPresetBar';
import PatternPicker from './PatternPicker';
import { shortModel, normalizeBackend, DEFAULT_BACKEND } from './coordinatorData';
import StackEngineSelect from './StackEngineSelect';
import { unknownModels } from './coordinatorAutotuneKeys';

let seq = 100;
const nextId = () => `n${seq++}`;

/**
 * Coordinator canvas. Left: synced roster. Right: pattern templates plus the
 * directed execution graph. Owns selection, edge-linking, and the edit draft;
 * agents and edges live in the parent so the Workspace can read them.
 */
export default function ConfigureAgents({
  patternName, patternId = null, onSelectPattern, agents, edges, setAgents, setEdges, onLaunch,
  models, launching = false, deployStatus = 'idle', deployMsg = '',
  launchError = null, caption = '', onResetGraph, onRestoreDefaults,
  risk = null, autotune = null, tunedPlan = null, onAutotune, onReloadModels, kvReadings = [],
  showRounds = false, rounds = 2, onRoundsChange,
  savedGraphs = [], loadedGraphName = null, onSaveGraph, onLoadGraph, onDeleteGraph,
  launchTarget = null, presetsFetched = true,
}) {
  const [selectedId, setSelectedId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [addEdgeMode, setAddEdgeMode] = useState(false);
  // The pending edge source is mirrored in a ref so the click handler reads the
  // latest value synchronously; the state copy only drives the node highlight.
  const [pendingEdgeFrom, setPendingEdgeFrom] = useState(null);
  const pendingRef = useRef(null);
  // Set only for the agent this Add click just created. Cancel rolls that row
  // back; Save clears it. Edit on an existing row leaves the ref null.
  const pendingNewRef = useRef(null);
  const setPending = useCallback((id) => { pendingRef.current = id; setPendingEdgeFrom(id); }, []);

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
      role: 'New agent role', backend: normalizeBackend(firstBackend) || DEFAULT_BACKEND,
      x: 60 + (agents.length % 4) * 260, y: 40 + Math.floor(agents.length / 4) * 190,
    };
    pendingNewRef.current = id;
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

  // Escape leaves Add Edge mode. The editor owns Escape while it is open, and
  // this must not delete the selected node (Delete already does that).
  useEffect(() => {
    if (!addEdgeMode || editing) return undefined;
    const onEsc = (e) => {
      if (e.key !== 'Escape') return;
      setAddEdgeMode(false);
      setPending(null);
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [addEdgeMode, editing, setPending]);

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

  // Stack-wide engine change: rewrite every agent's backend. The model stays as
  // it is on purpose — models are per-engine (vLLM needs safetensors, llama.cpp
  // needs GGUF) and silently clearing them would discard the operator's choices.
  // The selector says to re-check assignments instead.
  const selectEngine = useCallback((engineId) => {
    setAgents((prev) => prev.map((a) => (a.backend === engineId ? a : { ...a, backend: engineId })));
  }, [setAgents]);

  const saveAgent = useCallback((draft) => {
    pendingNewRef.current = null;
    setAgents((list) => list.map((a) => (a.id === draft.id ? draft : a)));
    setEditing(null);
  }, [setAgents]);

  // Cancel or backdrop on the agent this Add just created removes it. Cancel
  // on an agent that was already in the roster only closes the editor.
  const dismissEdit = useCallback(() => {
    const id = pendingNewRef.current;
    const rollback = !!(id && editing && editing.id === id);
    pendingNewRef.current = null;
    if (rollback) {
      deleteAgent(id);
      setSelectedId(null);
    }
    setEditing(null);
  }, [editing, deleteAgent]);

  // An agent pointing at a model that is no longer in the scanned catalogue is
  // charged modelWeightRam's 8B FALLBACK_SIZE_B, so the projection — and every
  // auto-tune decision built on it — is a guess, and the launch will reject the
  // agent as unresolved. EditAgentModal deliberately keeps the missing path
  // selectable so the roster isn't silently rewritten, which means nothing else
  // in the UI shows this. Flag it here rather than moving the estimator's
  // fallback, which is the shared oracle for the launch gate.
  const missingModels = useMemo(() => unknownModels(agents, models), [agents, models]);
  useEffect(() => {
    if (missingModels.size === 0) return;
    console.warn('ConfigureAgents: agents on models missing from the catalogue:',
      agents.filter((a) => missingModels.has(a.id)).map((a) => `${a.name} → ${a.model}`));
  }, [missingModels, agents]);

  return (
    <div className="cf-screen cf-configure">
      <div className="cf-configure__top">
        <h1 className="cf-configure__title">
          Configure Agents <span className="cf-pill">{patternName}</span>
        </h1>
        <div className="cf-configure__actions">
          <button type="button" className="cf-btn cf-btn--light" onClick={onLaunch}
            disabled={launching || agents.length === 0}>
            {launching || deployStatus === 'deploying'
              ? 'Launching…'
              : <>Workspace Prompt <span aria-hidden="true">→</span></>}
          </button>
        </div>
      </div>
      <StackEngineSelect agents={agents} onSelect={selectEngine} disabled={launching} />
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
            {agents.map((a) => (
              <li key={a.id} className="cf-roster__item">
                <div className="cf-roster__meta">
                  <span className="cf-roster__name">{a.name}</span>
                  <span className="cf-roster__model" title={a.model}>{shortModel(a.model) || a.model}</span>
                  {missingModels.has(a.id) && (
                    <span className="cf-roster__warn" role="img" aria-label="Model missing from catalogue"
                      title="This model is not in the scanned catalogue — memory is estimated and launch will fail. Pick another in Edit.">⚠</span>
                  )}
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
            ⓘ Add agents here or from the graph on the right — the list and graph stay in sync.
          </p>
        </aside>
        )}
        right={(
        <section className="cf-graph">
          <div className="cf-graph__head">
            <h2 className="cf-graph__title">🕸 Agent Execution Graph</h2>
            {onSelectPattern && (
              <PatternPicker selected={patternId} onSelect={onSelectPattern} />
            )}
            <div className="cf-graph__tools">
              <button type="button"
                className={`cf-btn cf-btn--ghost cf-btn--sm${addEdgeMode ? ' cf-btn--on' : ''}`}
                onClick={toggleAddEdge}>🔗 Add Edge</button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={addNode}>
                + Add Node</button>
              <button type="button" className="cf-btn cf-btn--warn cf-btn--sm" onClick={resetGraph}
                disabled={!patternId}
                title="Re-apply the pattern's default relationships over the current agents">
                ↺ Reset to Pattern</button>
              <button type="button" className="cf-btn cf-btn--warn cf-btn--sm" onClick={restoreDefaults}
                title="Restore the default agents and relationships, discarding all changes">
                ⤺ Restore Defaults</button>
              {onReloadModels && (
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm"
                  onClick={onReloadModels}
                  title="Re-scan the models directory. The catalogue also refreshes when this window regains focus.">
                  ↻ Refresh Models</button>
              )}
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
              onDeleteGraph={onDeleteGraph}
              launchTarget={launchTarget} presetsFetched={presetsFetched}
            />
          )}
          <ResizableGraph
            initial={520}
            min={280}
            storageKey="cf-graph-height"
            label="Resize execution graph"
          >
            <AgentGraph
              agents={agents} edges={edges} selectedId={selectedId}
              onSelect={setSelectedId} onMove={moveNode} onDeleteEdge={deleteEdge}
              addEdgeMode={addEdgeMode} pendingEdgeFrom={pendingEdgeFrom}
              onNodeEdgeClick={onNodeEdgeClick} onAreaClick={onAreaClick}
              onConnect={connect} onDeleteNode={deleteAgent}
            />
          </ResizableGraph>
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

      <EditAgentModal agent={editing} models={models} onSave={saveAgent} onCancel={dismissEdit} />
    </div>
  );
}
