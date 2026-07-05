import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ConfigureAgents from './ConfigureAgents';

// Drives the real two-click Add Edge interaction through a stateful harness so
// the roster/graph stay in sync exactly as they do under CoordinatorLayout.
function Harness() {
  const [agents, setAgents] = useState([
    { id: 'a', name: 'Alpha', model: 'm', role: 'r', backend: 'mlx', x: 10, y: 10 },
    { id: 'b', name: 'Beta', model: 'm', role: 'r', backend: 'mlx', x: 300, y: 10 },
  ]);
  const [edges, setEdges] = useState([]);
  return (
    <ConfigureAgents
      patternName="Router" agents={agents} edges={edges}
      setAgents={setAgents} setEdges={setEdges} models={[]}
      onBack={() => {}} onLaunch={() => {}}
    />
  );
}

const edgeCount = (c) => c.querySelectorAll('path.cf-edge').length;
const nodes = (c) => Array.from(c.querySelectorAll('.cf-node'));

test('Add Edge connects two nodes with a directed edge', () => {
  const { container } = render(<Harness />);
  expect(edgeCount(container)).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: /Add Edge/i }));
  const [alpha, beta] = nodes(container);
  fireEvent.pointerDown(alpha); // pick source
  expect(edgeCount(container)).toBe(0); // no edge until the target is picked
  fireEvent.pointerDown(beta);  // complete edge

  expect(edgeCount(container)).toBe(1);
  // The edge carries a direction arrowhead.
  const edge = container.querySelector('path.cf-edge');
  expect(edge.getAttribute('marker-end')).toContain('cf-arrow');
});

test('Add Edge chains multiple edges and rejects self-loops and duplicates', () => {
  const { container } = render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: /Add Edge/i }));
  const [alpha, beta] = nodes(container);

  fireEvent.pointerDown(alpha);
  fireEvent.pointerDown(beta); // a -> b
  fireEvent.pointerDown(beta);
  fireEvent.pointerDown(alpha); // b -> a (mode persists, so chaining works)
  expect(edgeCount(container)).toBe(2);

  fireEvent.pointerDown(alpha);
  fireEvent.pointerDown(beta); // duplicate a -> b, rejected
  fireEvent.pointerDown(alpha);
  fireEvent.pointerDown(alpha); // self-loop, rejected
  expect(edgeCount(container)).toBe(2);
});

test('clicking empty canvas cancels an in-progress link', () => {
  const { container } = render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: /Add Edge/i }));
  const [alpha, beta] = nodes(container);
  const area = container.querySelector('.cf-graph-area');

  fireEvent.pointerDown(alpha); // pick source
  fireEvent.click(area);        // cancel
  fireEvent.pointerDown(beta);  // now treated as a fresh source, not a target
  expect(edgeCount(container)).toBe(0);
});
