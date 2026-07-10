import {
  routingNoteFor, reachabilityFor, unreachableInGraph, SYNTHESIS_AGENTS,
} from './routingNotes';

const ROSTER = [
  { id: 'lead', name: 'Lead' },
  { id: 'coder', name: 'Coder' },
  { id: 'ghost', name: 'Ghost' },
];

test('flat-mode patterns (fanout/swarm) DO route to scout + mlx-scout', () => {
  for (const id of ['fanout', 'swarm']) {
    const n = routingNoteFor(id);
    expect(n.mode).toBe('flat');
    expect(n.reaches).toBe(true);
    expect(n.tone).toBe('warn');
  }
});

test('cascade/pipeline/router patterns do NOT route to scout + mlx-scout', () => {
  for (const id of ['orchestrator', 'hierarchical', 'debate', 'pipeline', 'reflective', 'router']) {
    const n = routingNoteFor(id);
    expect(n.reaches).toBe(false);
    expect(n.tone).toBe('info');
  }
});

test('cascade note names `synthesis` as the resolved reducer', () => {
  expect(routingNoteFor('orchestrator').detail).toMatch(/synthesis/);
  expect(routingNoteFor('orchestrator').mode).toBe('cascade');
});

test('every note carries the three synthesis-tagged agents', () => {
  const n = routingNoteFor('router');
  expect(n.agents).toBe(SYNTHESIS_AGENTS);
  expect(n.agents.map((a) => a.name).sort()).toEqual(['mlx-scout', 'scout', 'synthesis']);
});

test('unknown pattern id degrades to a safe fallback note, no throw', () => {
  const n = routingNoteFor('does-not-exist');
  expect(n.reaches).toBe(false);
  expect(n.mode).toBe('custom');
  expect(n.patternName).toBe('does-not-exist');
});

test('reachability: an edge-less swarm topology is a full broadcast', () => {
  const r = reachabilityFor('swarm', ROSTER);
  expect(r.broadcast).toBe(true);
  expect(r.unreachable).toHaveLength(0);
});

test('reachability: live edges override — an unwired agent is flagged unreachable', () => {
  // Ghost has no edge → deployed but never invoked.
  const edges = [{ from: 'lead', to: 'coder' }];
  const r = reachabilityFor('orchestrator', ROSTER, edges);
  expect(r.broadcast).toBe(false);
  expect(r.unreachable.map((a) => a.id)).toEqual(['ghost']);
});

test('reachability: every agent wired → nothing flagged', () => {
  const edges = [{ from: 'lead', to: 'coder' }, { from: 'coder', to: 'ghost' }];
  const r = reachabilityFor('orchestrator', ROSTER, edges);
  expect(r.unreachable).toHaveLength(0);
});

test('reachability: empty roster never throws and flags nothing', () => {
  expect(reachabilityFor('orchestrator', []).unreachable).toHaveLength(0);
  expect(reachabilityFor('orchestrator', null).unreachable).toHaveLength(0);
});

test('unreachableInGraph: a freshly-added edge-less agent is flagged', () => {
  const roster = [...ROSTER, { id: 'added', name: 'Added' }];
  const edges = [{ from: 'lead', to: 'coder' }, { from: 'coder', to: 'ghost' }];
  expect(unreachableInGraph(roster, edges).map((a) => a.id)).toEqual(['added']);
});

test('unreachableInGraph: no edges (broadcast) flags nothing', () => {
  expect(unreachableInGraph(ROSTER, [])).toHaveLength(0);
  expect(unreachableInGraph(ROSTER, null)).toHaveLength(0);
});

test('routingNoteFor threads reachability from live edges', () => {
  const n = routingNoteFor('orchestrator', ROSTER, [{ from: 'lead', to: 'coder' }]);
  expect(n.reach.unreachable.map((a) => a.id)).toEqual(['ghost']);
});
