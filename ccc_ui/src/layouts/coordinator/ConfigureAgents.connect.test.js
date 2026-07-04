import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ConfigureAgents from './ConfigureAgents';
import { nodeAt } from './AgentGraph';

// NODE_W=190, NODE_H=74. Alpha spans x[10,200] y[10,84]; Beta x[300,490] y[10,84].
const A = { id: 'a', name: 'Alpha', model: 'm', role: 'r', backend: 'mlx', x: 10, y: 10 };
const B = { id: 'b', name: 'Beta', model: 'm', role: 'r', backend: 'mlx', x: 300, y: 10 };

function Harness() {
  const [agents, setAgents] = useState([A, B]);
  const [edges, setEdges] = useState([]);
  return (
    <ConfigureAgents
      patternName="Router" agents={agents} edges={edges}
      setAgents={setAgents} setEdges={setEdges} models={['gpt-x']}
      onBack={() => {}} onLaunch={() => {}}
    />
  );
}

const handles = (c) => Array.from(c.querySelectorAll('.cf-node__handle'));
const area = (c) => c.querySelector('.cf-graph-area');

// --- hit-test used by drag-to-connect (jsdom can't carry real pointer coords,
//     so the drop-target math is verified as a pure unit here) ---
test('nodeAt resolves the node under a point, or nothing in the gaps', () => {
  const agents = [A, B];
  expect(nodeAt(agents, 320, 20).id).toBe('b'); // inside Beta
  expect(nodeAt(agents, 20, 20).id).toBe('a');  // inside Alpha
  expect(nodeAt(agents, 250, 20)).toBeUndefined(); // between the two nodes
  expect(nodeAt(agents, 320, 300)).toBeUndefined(); // below both
});

// --- the gesture wiring: pressing a node's handle starts a live connection ---
test('pressing a node handle begins a connection (preview edge shown)', () => {
  const { container } = render(<Harness />);
  expect(container.querySelector('.cf-edge--preview')).toBeNull();

  fireEvent.pointerDown(handles(container)[0]); // grab Alpha's handle
  expect(container.querySelector('.cf-edge--preview')).not.toBeNull();

  // Releasing on empty space (jsdom coords resolve to 0,0 → no target) ends it
  // without creating a real edge.
  fireEvent.pointerUp(area(container));
  expect(container.querySelectorAll('path.cf-edge:not(.cf-edge--preview)')).toHaveLength(0);
  expect(container.querySelector('.cf-edge--preview')).toBeNull();
});

test('+ Add Node opens the editor so the new agent can be configured', () => {
  render(<Harness />);
  expect(screen.queryByText('Edit Agent')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Add Node/i }));
  expect(screen.queryByText('Edit Agent')).not.toBeNull();
});
