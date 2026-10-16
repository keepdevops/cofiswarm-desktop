import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ConfigureAgents from './ConfigureAgents';

// Stateful harness mirroring CoordinatorLayout: the roster list and the graph
// share the same agents/edges state, so these tests exercise the real sync.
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

const nodes = (c) => Array.from(c.querySelectorAll('.cf-node'));
const rosterItems = (c) => Array.from(c.querySelectorAll('.cf-roster__item'));
const edgeCount = (c) => c.querySelectorAll('path.cf-edge').length;
const addNode = () => fireEvent.click(screen.getByRole('button', { name: /Add Node/i }));
const addEdgeMode = () => fireEvent.click(screen.getByRole('button', { name: /Add Edge/i }));

test('+ Add Node adds a node to the graph and a synced roster row', () => {
  const { container } = render(<Harness />);
  expect(nodes(container)).toHaveLength(2);
  expect(rosterItems(container)).toHaveLength(2);

  addNode();

  expect(nodes(container)).toHaveLength(3);
  expect(rosterItems(container)).toHaveLength(3);
  // The new node is labelled and appears in both the graph and the roster.
  expect(screen.getAllByText('Agent 3').length).toBeGreaterThanOrEqual(2);
});

test('“Add Agent” in the Agents-in-Workflow panel adds a synced agent', () => {
  const { container } = render(<Harness />);
  expect(rosterItems(container)).toHaveLength(2);
  expect(nodes(container)).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: /Add Agent/i }));

  expect(rosterItems(container)).toHaveLength(3); // roster grew
  expect(nodes(container)).toHaveLength(3);       // graph stays in sync
  expect(screen.queryByText('Edit Agent')).not.toBeNull(); // editor opens for it
});

test('a newly added node can be connected with Add Edge', () => {
  const { container } = render(<Harness />);
  addNode(); // -> third node

  addEdgeMode();
  const all = nodes(container);
  const newNode = all[all.length - 1];
  fireEvent.pointerDown(all[0]);   // Alpha as source
  fireEvent.pointerDown(newNode);  // new node as target
  expect(edgeCount(container)).toBe(1);
});

test('“Restore Defaults” invokes the reset callback and clears selection', () => {
  const onRestoreDefaults = jest.fn();
  function H() {
    const [agents, setAgents] = useState([
      { id: 'a', name: 'Alpha', model: 'm', role: 'r', backend: 'mlx', x: 10, y: 10 },
    ]);
    const [edges, setEdges] = useState([]);
    return (
      <ConfigureAgents patternName="Router" agents={agents} edges={edges}
        setAgents={setAgents} setEdges={setEdges} models={[]}
        onRestoreDefaults={onRestoreDefaults} onBack={() => {}} onLaunch={() => {}} />
    );
  }
  const { container } = render(<H />);
  fireEvent.pointerDown(container.querySelector('.cf-node')); // select → ✕ appears
  expect(container.querySelector('.cf-node__del')).not.toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /Restore Defaults/i }));
  expect(onRestoreDefaults).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.cf-node__del')).toBeNull(); // selection cleared
});

test('selecting a node reveals a ✕ that deletes the agent in the graph', () => {
  const { container } = render(<Harness />);
  expect(container.querySelector('.cf-node__del')).toBeNull(); // nothing selected yet

  const [alpha] = nodes(container);
  fireEvent.pointerDown(alpha); // select it
  const del = container.querySelector('.cf-node__del');
  expect(del).not.toBeNull();

  fireEvent.click(del);
  expect(nodes(container)).toHaveLength(1);
  expect(rosterItems(container)).toHaveLength(1);
});

test('Delete key removes the selected node', () => {
  const { container } = render(<Harness />);
  fireEvent.pointerDown(nodes(container)[0]); // select
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(nodes(container)).toHaveLength(1);
});

test('deleting an agent removes its node, roster row, and connected edges', () => {
  const { container } = render(<Harness />);
  addNode(); // "Agent 3"

  // Connect Alpha -> Agent 3 so the delete must also drop the edge.
  addEdgeMode();
  const all = nodes(container);
  fireEvent.pointerDown(all[0]);
  fireEvent.pointerDown(all[all.length - 1]);
  expect(edgeCount(container)).toBe(1);

  fireEvent.click(screen.getByRole('button', { name: /Delete Agent 3/i }));

  expect(nodes(container)).toHaveLength(2);
  expect(rosterItems(container)).toHaveLength(2);
  expect(edgeCount(container)).toBe(0);
});

test('Cancel on a newly added agent removes it from the roster and the graph', () => {
  const { container } = render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: /Add Agent/i }));
  expect(rosterItems(container)).toHaveLength(3);
  expect(screen.getByRole('dialog', { name: 'Edit agent' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  expect(rosterItems(container)).toHaveLength(2);
  expect(nodes(container)).toHaveLength(2);
  expect(screen.queryByText('Agent 3')).toBeNull();
  expect(screen.queryByRole('dialog', { name: 'Edit agent' })).toBeNull();
  expect(container.querySelector('.cf-node__del')).toBeNull();
});

test('Cancel on an existing agent leaves that agent in the roster', () => {
  const { container } = render(<Harness />);
  fireEvent.click(screen.getAllByRole('button', { name: /Edit/i })[0]);
  expect(screen.getByRole('dialog', { name: 'Edit agent' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  expect(rosterItems(container)).toHaveLength(2);
  expect(nodes(container)).toHaveLength(2);
  expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);
  expect(screen.queryByRole('dialog', { name: 'Edit agent' })).toBeNull();
});

test('Cancel after saving a new agent does not remove it', () => {
  const { container } = render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: /Add Agent/i }));
  fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
  expect(screen.queryByRole('dialog', { name: 'Edit agent' })).toBeNull();
  expect(rosterItems(container)).toHaveLength(3);

  const row = rosterItems(container).find((el) => el.textContent.includes('Agent 3'));
  fireEvent.click(row.querySelector('button.cf-link'));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  expect(rosterItems(container)).toHaveLength(3);
  expect(nodes(container)).toHaveLength(3);
  expect(screen.getAllByText('Agent 3').length).toBeGreaterThan(0);
  expect(screen.queryByRole('dialog', { name: 'Edit agent' })).toBeNull();
});
