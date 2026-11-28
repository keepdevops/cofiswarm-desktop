import React, { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import AgentGraph from './AgentGraph';
import EditAgentModal from './EditAgentModal';
import PendingEditsNotice from './PendingEditsNotice';
import ResizableColumns from './ResizableColumns';
import ResizableGraph from './ResizableGraph';
import RiskAdvisor from './RiskAdvisor';
import CoordinatorMemoryPanel from './CoordinatorMemoryPanel';
import KvSlotsPanel from './KvSlotsPanel';
import DeployProgress from './DeployProgress';
import GraphPresetBar from './GraphPresetBar';
import PatternPicker from './PatternPicker';
import { normalizeBackend, DEFAULT_BACKEND } from './coordinatorData';
import ConfigureRoster from './ConfigureRoster';
import GraphToolbar from './GraphToolbar';
import StackEngineSelect from './StackEngineSelect';
import { unknownModels } from './coordinatorAutotuneKeys';
import { withBackend, modelForBackend } from './backendModelCheck';
import { usePreviewOr } from './useConfigurePreview';
import BackendMismatchNotice from './BackendMismatchNotice';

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
  launchError = null, caption = '', onResetGraph, onRestoreDefaults, pendingEdits = 0, onDiscardEdits,
  autotune = null, tunedPlan = null, onAutotune, onReloadModels, kvReadings = [],
  showRounds = false, rounds = 2, onRoundsChange, showRouting = false, routingBlocked = false, runAll = false, onRunAllChange,
  savedGraphs = [], loadedGraphName = null, onSaveGraph, onLoadGraph, onDeleteGraph,
  launchTarget = null, presetsFetched = true, online = true, planState = null,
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
    // A name the router can address (see AGENT_NAME_RE), and one nobody has yet:
    // after a delete, the count alone would hand out a name that is taken.
    const taken = new Set(agents.map((a) => a.name));
    let n = agents.length + 1;
    while (taken.has(`agent-${n}`)) n += 1;
    const agent = {
      id, name: `agent-${n}`, model: firstModel || '',
      role: 'New agent role', backend: normalizeBackend(firstBackend) || DEFAULT_BACKEND,
      x: 60 + (agents.length % 4) * 260, y: 40 + Math.floor(agents.length / 4) * 190,
    };
    pendingNewRef.current = id;
    setAgents((list) => [...list, agent]);
    setSelectedId(id);
    setEditing(agent);
  }, [setAgents, agents, models]);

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

  // Stack-wide engine: rewrite every backend and pick a catalogue model that
  // engine can load (GGUF vs a weight directory). Re-clicking remaps too.
  const selectEngine = useCallback((engineId) => {
    setAgents((prev) => prev.map((a) => {
      const next = { ...a, backend: engineId };
      const path = modelForBackend(a.model, engineId, models);
      if (path) next.model = path;
      return next;
    }));
  }, [setAgents, models]);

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
  // sized by auto-tune on a guess, and the launch will reject the agent as
  // unresolved. EditAgentModal deliberately keeps the missing path selectable so
  // the roster isn't silently rewritten, which means nothing else in the UI
  // shows this. Flag it here.
  const missingModels = useMemo(() => unknownModels(agents, models), [agents, models]);
  useEffect(() => {
    if (missingModels.size === 0) return;
    console.warn('ConfigureAgents: agents on models missing from the catalogue:',
      agents.filter((a) => missingModels.has(a.id)).map((a) => `${a.name} → ${a.model}`));
  }, [missingModels, agents]);
  const { preview, problems: planProblems, budget, offline, loading, refused, unjudged, error: planError } =
    usePreviewOr(planState, agents, online);
  const backendProblems = useMemo(() => withBackend(planProblems, agents), [planProblems, agents]);

  return (
    <div className="cf-screen cf-configure">
      <div className="cf-configure__top">
        <h1 className="cf-configure__title">
          Configure Agents <span className="cf-pill">{patternName}</span>
        </h1>
        <div className="cf-configure__actions">
          <button type="button" className="cf-btn cf-btn--light" onClick={onLaunch}
            disabled={agents.length === 0}>
            <>Workspace Prompt <span aria-hidden="true">→</span></>
          </button>
        </div>
      </div>
      <StackEngineSelect agents={agents} onSelect={selectEngine} disabled={launching} />
      <BackendMismatchNotice problems={backendProblems} models={models} error={unjudged} />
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
      <PendingEditsNotice count={pendingEdits} onDiscard={onDiscardEdits} />
      {launchError && deployStatus !== 'error' && !launching && (
        <p className="cf-deploy-status cf-deploy-status--error">Launch error: {launchError}</p>
      )}

      <RiskAdvisor budget={budget} offline={offline} loading={loading} refused={refused} error={planError}
        autotune={autotune} tunedPlan={tunedPlan}
        onAutotune={onAutotune} onRestore={onRestoreDefaults} />

      <CoordinatorMemoryPanel budget={budget} offline={offline} loading={loading} error={planError} servers={preview?.servers}
        kvReadings={kvReadings} />
      <KvSlotsPanel active={kvReadings.length > 0} />

      <ResizableColumns
        left={(
        <ConfigureRoster agents={agents} missingModels={missingModels}
          onAdd={addNode} onEdit={setEditing} onDelete={deleteAgent} />
        )}
        right={(
        <section className="cf-graph">
          <div className="cf-graph__head">
            <h2 className="cf-graph__title">🕸 Agent Execution Graph</h2>
            {onSelectPattern && (
              <PatternPicker selected={patternId} onSelect={onSelectPattern} />
            )}
            <GraphToolbar
              addEdgeMode={addEdgeMode} onToggleAddEdge={toggleAddEdge} onAddNode={addNode}
              onResetGraph={resetGraph} canReset={!!patternId}
              onRestoreDefaults={restoreDefaults} onReloadModels={onReloadModels}
              showRounds={showRounds} rounds={rounds} onRoundsChange={onRoundsChange}
              showRouting={showRouting} routingBlocked={routingBlocked} runAll={runAll} onRunAllChange={onRunAllChange}
            />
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

      <EditAgentModal agent={editing} models={models} roster={agents} takenNames={agents.map((a) => a.name)}
        onSave={saveAgent} onCancel={dismissEdit} />
    </div>
  );
}
