import { patternTopology } from './coordinatorTopology';

const agents = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() }));
const ids = agents.map((a) => a.id);
const topo = (p) => patternTopology(p, agents);
const has = (edges, from, to) => edges.some((e) => e.from === from && e.to === to);
const key = (e) => `${e.from}->${e.to}`;

test('every pattern yields edges that reference only real agents, with unique ids', () => {
  ['orchestrator', 'fanout', 'hierarchical', 'pipeline', 'router', 'swarm', 'debate', 'reflective']
    .forEach((p) => {
      const { edges, positions } = topo(p);
      edges.forEach((e) => {
        expect(ids).toContain(e.from);
        expect(ids).toContain(e.to);
        expect(e.from).not.toBe(e.to); // no self-loops
      });
      expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length); // unique ids
      expect(new Set(edges.map(key)).size).toBe(edges.length);          // no duplicate relations
      ids.forEach((id) => expect(positions[id]).toBeDefined());          // every node placed
    });
});

test('pipeline is a linear chain a→b→c→d', () => {
  const { edges } = topo('pipeline');
  expect(edges).toHaveLength(3);
  expect(has(edges, 'a', 'b') && has(edges, 'b', 'c') && has(edges, 'c', 'd')).toBe(true);
});

test('orchestrator and router fan a single manager out to every worker', () => {
  ['orchestrator', 'router'].forEach((p) => {
    const { edges } = topo(p);
    expect(edges).toHaveLength(3);
    expect(edges.every((e) => e.from === 'a')).toBe(true);
  });
});

test('fan-out routes source→workers→reducer', () => {
  const { edges } = topo('fanout');
  expect(has(edges, 'a', 'b') && has(edges, 'b', 'd')).toBe(true); // through worker b
  expect(has(edges, 'a', 'c') && has(edges, 'c', 'd')).toBe(true); // through worker c
});

test('reflective adds a loop-back edge closing the cycle', () => {
  const { edges } = topo('reflective');
  expect(has(edges, 'd', 'a')).toBe(true);
  expect(edges).toHaveLength(ids.length); // chain (n-1) + 1 loop-back
});

test('swarm has every agent answer independently — no edges, no reduce', () => {
  const { edges, positions } = topo('swarm');
  // Parallel swarm: no handoff, no map-reduce. Every agent answers on its own.
  expect(edges).toHaveLength(0);
  ids.forEach((id) => expect(positions[id]).toBeDefined()); // all still laid out
});

test('reflective forms per-cell loops that hand off, not one giant ring', () => {
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: id }));
  const { edges } = patternTopology('reflective', six); // cells [a,b,c] [d,e,f]
  expect(has(edges, 'c', 'a')).toBe(true); // cell 1 loops improve→generate
  expect(has(edges, 'f', 'd')).toBe(true); // cell 2 loops improve→generate
  expect(has(edges, 'c', 'd')).toBe(true); // cell 1 hands refined work to cell 2
  expect(has(edges, 'f', 'a')).toBe(false); // NOT a single 6-node ring
});

test('debate exchanges both ways with the moderator and rebuts between opponents', () => {
  const { edges } = topo('debate'); // moderator=a, opponents b(left) & c(right)
  expect(has(edges, 'a', 'b') && has(edges, 'b', 'a')).toBe(true); // dispatch + judgment
  expect(has(edges, 'a', 'c') && has(edges, 'c', 'a')).toBe(true);
  expect(has(edges, 'b', 'c') && has(edges, 'c', 'b')).toBe(true); // bidirectional rebuttal
});

test('acyclic patterns place each sender toward the start of the canvas', () => {
  const forward = (pattern, axis) => {
    const { edges, positions } = topo(pattern);
    expect(edges.length).toBeGreaterThan(0);
    edges.forEach((e) => {
      expect(positions[e.from][axis]).toBeLessThanOrEqual(positions[e.to][axis]);
    });
  };
  forward('pipeline', 'x');
  forward('fanout', 'x');
  forward('router', 'x');
  forward('orchestrator', 'y');
  forward('hierarchical', 'y');
  expect(topo('swarm').edges).toHaveLength(0);
});

test('debate and reflective keep their back-edges', () => {
  expect(has(topo('debate').edges, 'b', 'a')).toBe(true);
  expect(has(topo('reflective').edges, 'd', 'a')).toBe(true);
});

test('degenerate rosters produce no edges', () => {
  expect(patternTopology('pipeline', []).edges).toHaveLength(0);
  expect(patternTopology('swarm', [{ id: 'solo' }]).edges).toHaveLength(0);
});
