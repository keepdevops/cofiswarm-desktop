import React, { useCallback, useEffect, useMemo, useState } from 'react';
import AgentGraph from './AgentGraph';
import ResizableGraph from './ResizableGraph';
import { useGraphViewport } from './useGraphViewport';
import FloatingPanel from './FloatingPanel';

const CLIP = 72;
const SIM_MS = 1400;
const SIM_LINES = [
  'scope the change',
  'check the schema',
  'draft the patch',
  'review the diff',
  'run the tests',
];

/** One hop of the offline demo. A real stream replaces this entirely. */
export function simulationFrame(agents, edges, tick) {
  const nameOf = (id) => agents.find((a) => a.id === id)?.name || id;
  const names = agents.map((a) => a.name || a.id).filter(Boolean);
  if (!names.length) return { loading: false, responses: {}, stageOutputs: [] };
  const text = SIM_LINES[tick % SIM_LINES.length];
  if (!edges.length) {
    const name = names[tick % names.length];
    return {
      loading: true,
      responses: { [name]: text },
      stageOutputs: [{ step: 1, agent: name, output: '' }],
    };
  }
  const edge = edges[tick % edges.length];
  const from = nameOf(edge.from);
  const to = nameOf(edge.to);
  return {
    loading: true,
    responses: { [from]: text },
    stageOutputs: [
      { step: 1, agent: from, output: text },
      { step: 2, agent: to, output: '' },
    ],
  };
}

/** A diagram cell or fence is not the message. Keep the first sentence. */
function proseLine(line) {
  const stripped = line
    .replace(/```[\w-]*/g, ' ')
    .replace(/[|+\-=<>*`#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = stripped.split(' ').filter((w) => /[A-Za-z]{3}/.test(w));
  return words.length >= 3 ? stripped : '';
}

/** One line of real stream text, short enough to sit on an edge or node. */
export function clipMessage(text, limit = CLIP) {
  const lines = String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const sentence = lines.map(proseLine).find(Boolean);
  const t = sentence || lines.join(' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length <= limit ? t : `${t.slice(0, limit - 1)}…`;
}

/** The newest tokens, so a live chip moves as the stream grows. */
export function clipLive(text, limit = CLIP) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length <= limit ? flat : `…${flat.slice(-(limit - 1))}`;
}

/**
 * Agents the live stream has named as in flight. Stage rows stay open until
 * agent_done fills `output`. Token-only modes (flat, swarm, router) name
 * speakers via `responses` keys.
 */
export function speakingNames(loading, responses, stageOutputs) {
  if (!loading) return [];
  const open = (stageOutputs || [])
    .filter((s) => s && s.agent && !s.output)
    .map((s) => s.agent);
  if (open.length) return [...new Set(open)];
  return Object.keys(responses || {}).filter((name) => responses[name]);
}

function completedText(name, stages, responses) {
  for (let i = stages.length - 1; i >= 0; i -= 1) {
    if (stages[i].agent === name && stages[i].output) return stages[i].output;
  }
  // An open stage has no final output yet. The token stream is the message.
  return responses?.[name] || '';
}

/**
 * Handoffs to draw on the existing DAG while a prompt runs.
 * A stage that names both ends (`from`/`sender`/`source` + `to`/`agent`) uses
 * that pair. Otherwise the previous speaker is the sender and the new speaker
 * the receiver — and only when that directed edge is already on the canvas.
 * Message text is the sender’s completed stage output (or token text once that
 * agent is no longer open). Swarm (no edges) puts each agent’s own output on
 * its node.
 */
export function pathwayState({ agents = [], edges = [], loading = false, responses, stageOutputs }) {
  const speaking = speakingNames(loading, responses, stageOutputs);

  const nameById = Object.fromEntries(agents.map((a) => [a.id, a.name || a.id]));
  const allowed = new Map();
  edges.forEach((e) => {
    const from = nameById[e.from] || e.from;
    const to = nameById[e.to] || e.to;
    allowed.set(`${from}->${to}`, e.id);
  });

  const stages = (stageOutputs || []).filter((s) => s && s.agent);
  const hopMap = new Map();
  const push = (from, to) => {
    if (!from || !to || from === to) return;
    const edgeId = allowed.get(`${from}->${to}`);
    if (!edgeId) return;
    hopMap.set(`${from}->${to}`, {
      edgeId,
      from,
      text: completedText(from, stages, responses),
      to,
    });
  };

  if (stages.length) {
    stages.forEach((s, i) => {
      const namedFrom = s.from || s.sender || s.source || s.prev;
      const namedTo = s.to || s.receiver || s.agent;
      if (namedFrom && namedTo) {
        push(namedFrom, namedTo);
        return;
      }
      if (i > 0) push(stages[i - 1].agent, s.agent);
    });
  } else {
    const names = Object.keys(responses || {}).filter((n) => responses[n]);
    for (let i = 1; i < names.length; i += 1) push(names[i - 1], names[i]);
  }

  const speakingSet = new Set(speaking);
  const edgeNotes = {};
  hopMap.forEach((hop) => {
    const live = speakingSet.has(hop.from);
    edgeNotes[hop.edgeId] = {
      hot: speakingSet.has(hop.to),
      text: live ? clipLive(hop.text) : clipMessage(hop.text),
    };
  });

  // While an agent is speaking, the chip shows the newest tokens. After the
  // run, it keeps the first sentence. A swarm has no edge to hang that on.
  const nodeNotes = {};
  agents.forEach((a) => {
    const name = a.name || a.id;
    const raw = completedText(name, stages, responses) || responses?.[name];
    const text = speakingSet.has(name) ? clipLive(raw) : clipMessage(raw);
    if (text) nodeNotes[a.id] = text;
  });

  return { speaking, edgeNotes, nodeNotes };
}

/**
 * The execution graph during a live session. The speaking node stays lit, the
 * current handoff edge is highlighted and labeled with the sender’s text, and
 * the rest of the DAG stays visible but dim.
 */
export default function LivePathways({
  agents = [], edges = [], loading = false, responses, stageOutputs, caption = '',
  simulate = false,
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!simulate) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), SIM_MS);
    return () => clearInterval(id);
  }, [simulate]);
  const sim = useMemo(
    () => (simulate ? simulationFrame(agents, edges, tick) : null),
    [simulate, agents, edges, tick],
  );
  const { speaking, edgeNotes, nodeNotes } = useMemo(
    () => pathwayState({
      agents,
      edges,
      loading: sim ? sim.loading : loading,
      responses: sim ? sim.responses : responses,
      stageOutputs: sim ? sim.stageOutputs : stageOutputs,
    }),
    [agents, edges, loading, responses, stageOutputs, sim],
  );
  // A new node set (mode switch, relaunch) refits instead of keeping a stale pan.
  const nodeKey = agents.map((a) => a.id).join('|');
  const { view, frameRef, panHandlers, zoomIn, zoomOut, fit } = useGraphViewport(nodeKey);
  // Dragged node positions, per node set, so returning to a mode keeps them.
  // View-only: never written back to the Configure canvas.
  const [moved, setMoved] = useState({});
  const placed = useMemo(() => {
    const own = moved[nodeKey];
    return own ? agents.map((a) => (own[a.id] ? { ...a, ...own[a.id] } : a)) : agents;
  }, [agents, moved, nodeKey]);
  const moveNode = useCallback((id, x, y) => {
    setMoved((m) => ({ ...m, [nodeKey]: { ...m[nodeKey], [id]: { x, y } } }));
  }, [nodeKey]);
  const resetLayout = useCallback(() => {
    setMoved((m) => { const { [nodeKey]: _drop, ...rest } = m; return rest; });
    fit();
  }, [nodeKey, fit]);
  // Detached: the graph floats over the page in a movable window; a stub
  // holds its place in the session column.
  const [detached, setDetached] = useState(false);
  if (!agents.length) return null;
  const graph = (
        <div className="cf-graph-pan" ref={frameRef} {...panHandlers}
          title="Drag an agent to move it · drag the background to pan · ⌘/Ctrl + scroll to zoom">
          <AgentGraph
            readOnly
            movable
            onMove={moveNode}
            agents={placed}
            edges={edges}
            activeNames={speaking}
            edgeNotes={edgeNotes}
            nodeNotes={nodeNotes}
            view={view}
          />
          <div className="cf-graph-zoom" onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" className="cf-graph-zoom__btn" aria-label="Zoom out" onClick={zoomOut}>−</button>
            <button type="button" className="cf-graph-zoom__btn" aria-label="Zoom in" onClick={zoomIn}>+</button>
            <button type="button" className="cf-graph-zoom__btn" aria-label="Fit graph" onClick={fit}>Fit</button>
            <button type="button" className="cf-graph-zoom__btn" aria-label="Reset layout"
              title="Put dragged agents back" onClick={resetLayout} disabled={!moved[nodeKey]}>⟲</button>
            {!detached && (
              <button type="button" className="cf-graph-zoom__btn" aria-label="Detach graph"
                title="Pop out into a movable window" onClick={() => setDetached(true)}>⧉</button>
            )}
          </div>
        </div>
  );
  const legend = (
    <p className="cf-graph__legend">
      {speaking.length
        ? `Speaking: ${speaking.join(', ')}${sim ? ' · simulated' : ''}`
        : (caption || 'Directed pathways show who can send to whom.')}
    </p>
  );
  if (detached) {
    return (
      <section className="cf-live-graph cf-live-graph--detached" aria-label="Message pathways">
        <p className="cf-graph__legend">
          Message pathways is detached.{' '}
          <button type="button" className="cf-graph-zoom__btn" onClick={() => setDetached(false)}>Dock</button>
        </p>
        <FloatingPanel title="Message pathways" storageKey="cf-live-graph-float"
          onDock={() => setDetached(false)}>
          {graph}
          {legend}
        </FloatingPanel>
      </section>
    );
  }
  return (
    <section className="cf-live-graph" aria-label="Message pathways">
      <h2 className="cf-graph__title">Message pathways</h2>
      <ResizableGraph
        initial={240}
        min={160}
        storageKey="cf-live-graph-height"
        label="Resize message pathways"
      >
        {graph}
      </ResizableGraph>
      {legend}
    </section>
  );
}
