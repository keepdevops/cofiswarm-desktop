import React, { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import ConfigureAgents from './ConfigureAgents';

// cascade's live allow-list here admits only 'architect' (+ synthesizer); the
// other roster agents should get the soft "not in live allow-list" note.
// A plain function, not jest.fn — CRA's jest defaults to resetMocks:true, which
// would strip a module-scoped mock's implementation before the test runs.
const fetchAllowList = () =>
  Promise.resolve({ agents: ['architect'], synthesizer: 'synthesis', edges: [] });

function Harness() {
  const [agents, setAgents] = useState([
    { id: 'architect', name: 'architect', model: 'm', role: 'r', backend: 'mlx', x: 10, y: 10 },
    { id: 'scout', name: 'scout', model: 'm', role: 'r', backend: 'mlx', x: 300, y: 10 },
    { id: 'synthesis', name: 'synthesis', model: 'm', role: 'r', backend: 'mlx', x: 10, y: 200 },
  ]);
  const [edges, setEdges] = useState([{ id: 'e1', from: 'architect', to: 'scout' }]);
  return (
    <ConfigureAgents
      patternName="Orchestrator" patternId="orchestrator" online
      agents={agents} edges={edges} setAgents={setAgents} setEdges={setEdges}
      models={[{ path: 'm', name: 'm' }]} onBack={() => {}} onLaunch={() => {}}
      fetchAllowList={fetchAllowList}
    />
  );
}

test('flags roster agents the live base-mode allow-list would exclude', async () => {
  render(<Harness />);
  // scout is outside cascade's allow-list → soft informational note appears.
  await waitFor(() =>
    expect(screen.getAllByText(/not in live allow-list/i).length).toBeGreaterThan(0));
  // architect (in list) and synthesis (the synthesizer) are NOT flagged.
  const notes = screen.getAllByText(/not in live allow-list/i);
  expect(notes).toHaveLength(1);
});
