import React, { useMemo } from 'react';
import AgentGraph from './AgentGraph';
import ResizableGraph from './ResizableGraph';

const CLIP = 72;

/** One line of real stream text, short enough to sit on an edge or node. */
export function clipMessage(text, limit = CLIP) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length <= limit ? t : `${t.slice(0, limit - 1)}…`;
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
  const open = stages.some((s) => s.agent === name && !s.output);
  if (open) return '';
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
  if (!loading) return { speaking: [], edgeNotes: {}, nodeNotes: {} };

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
      text: clipMessage(completedText(from, stages, responses)),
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
    edgeNotes[hop.edgeId] = { hot: speakingSet.has(hop.to), text: hop.text };
  });

  const nodeNotes = {};
  if (edges.length === 0) {
    agents.forEach((a) => {
      const name = a.name || a.id;
      const text = clipMessage(responses?.[name] || completedText(name, stages, responses));
      if (text) nodeNotes[a.id] = text;
    });
  }

  return { speaking, edgeNotes, nodeNotes };
}

/**
 * The execution graph during a live session. The speaking node stays lit, the
 * current handoff edge is highlighted and labeled with the sender’s text, and
 * the rest of the DAG stays visible but dim.
 */
export default function LivePathways({
  agents = [], edges = [], loading = false, responses, stageOutputs, caption = '',
}) {
  const { speaking, edgeNotes, nodeNotes } = useMemo(
    () => pathwayState({ agents, edges, loading, responses, stageOutputs }),
    [agents, edges, loading, responses, stageOutputs],
  );
  if (!agents.length) return null;
  return (
    <section className="cf-live-graph" aria-label="Message pathways">
      <h2 className="cf-graph__title">Message pathways</h2>
      <ResizableGraph
        initial={240}
        min={160}
        storageKey="cf-live-graph-height"
        label="Resize message pathways"
      >
        <AgentGraph
          readOnly
          agents={agents}
          edges={edges}
          activeNames={speaking}
          edgeNotes={edgeNotes}
          nodeNotes={nodeNotes}
        />
      </ResizableGraph>
      <p className="cf-graph__legend">
        {speaking.length
          ? `Speaking: ${speaking.join(', ')}`
          : (caption || 'Directed pathways show who can send to whom.')}
      </p>
    </section>
  );
}
