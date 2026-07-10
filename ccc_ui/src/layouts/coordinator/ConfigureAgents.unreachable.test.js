import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ConfigureAgents from './ConfigureAgents';

// Harness mirroring CoordinatorLayout: roster + graph share agents/edges state.
// Starts with one edge (a→b) so the graph is NOT a broadcast — reachability is
// meaningful and a newly-added, edge-less agent should be flagged.
function Harness() {
  const [agents, setAgents] = useState([
    { id: 'a', name: 'Alpha', model: 'm', role: 'r', backend: 'mlx', x: 10, y: 10 },
    { id: 'b', name: 'Beta', model: 'm', role: 'r', backend: 'mlx', x: 300, y: 10 },
  ]);
  const [edges, setEdges] = useState([{ id: 'e1', from: 'a', to: 'b' }]);
  return (
    <ConfigureAgents
      patternName="Cascade" agents={agents} edges={edges}
      setAgents={setAgents} setEdges={setEdges} models={[{ path: 'm', name: 'm' }]}
      onBack={() => {}} onLaunch={() => {}}
    />
  );
}

const warnings = (c) => c.querySelectorAll('.cf-roster__warn');

test('wired agents are not flagged; an added edge-less agent is flagged', () => {
  const { container } = render(<Harness />);
  // a→b wires both — no warnings initially.
  expect(warnings(container)).toHaveLength(0);

  fireEvent.click(screen.getByRole('button', { name: /Add Node/i }));

  // The new agent has no edge, so exactly one "won't run" warning appears.
  expect(warnings(container)).toHaveLength(1);
  expect(screen.getByText(/won.t run/i)).toBeTruthy();
  // A Wire affordance is offered on the flagged row.
  expect(screen.getByRole('button', { name: /Wire/i })).toBeTruthy();
});
