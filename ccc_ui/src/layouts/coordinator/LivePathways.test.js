import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import LivePathways, { speakingNames } from './LivePathways';

const agents = [
  { id: 'Lead', name: 'Lead', x: 40, y: 40 },
  { id: 'Coder', name: 'Coder', x: 300, y: 40 },
];
const edges = [{ id: 'e1', from: 'Lead', to: 'Coder' }];

test('an idle graph keeps every directed pathway and lights nobody', () => {
  const { container } = render(
    <LivePathways agents={agents} edges={edges} loading={false} caption="chain" />,
  );
  const edge = container.querySelector('path.cf-edge');
  expect(edge).not.toBeNull();
  expect(edge.getAttribute('marker-end')).toContain('cf-arrow');
  expect(edge.classList.contains('cf-edge--dim')).toBe(false);
  expect(container.querySelector('.cf-node--speaking')).toBeNull();
  expect(container.querySelector('.cf-edge--hot')).toBeNull();
});

test('a stage event lights the speaking node and does not invent an edge traversal', () => {
  const { container } = render(
    <LivePathways
      agents={agents} edges={edges} loading
      stageOutputs={[{ step: 1, agent: 'Coder', output: '' }]}
    />,
  );
  const nodes = container.querySelectorAll('.cf-node');
  const coder = Array.from(nodes).find((n) => n.textContent.includes('Coder'));
  const lead = Array.from(nodes).find((n) => n.textContent.includes('Lead'));
  expect(coder.classList.contains('cf-node--speaking')).toBe(true);
  expect(lead.classList.contains('cf-node--dim')).toBe(true);
  expect(container.querySelector('path.cf-edge').classList.contains('cf-edge--dim')).toBe(true);
  expect(container.querySelector('.cf-edge--hot')).toBeNull();
  expect(container.querySelector('.cf-live-graph').textContent).toContain('Speaking: Coder');
});

test('a finished agent’s text rides the existing edge to the next speaker', () => {
  const { container } = render(
    <LivePathways
      agents={agents}
      edges={edges}
      loading
      responses={{ Lead: 'plan the module' }}
      stageOutputs={[
        { step: 1, agent: 'Lead', output: 'plan the module' },
        { step: 2, agent: 'Coder', output: '' },
      ]}
    />,
  );
  const edge = container.querySelector('path.cf-edge');
  expect(edge.classList.contains('cf-edge--hot')).toBe(true);
  expect(edge.classList.contains('cf-edge--dim')).toBe(false);
  expect(container.querySelector('.cf-edge__msg').textContent).toBe('plan the module');
  const coder = Array.from(container.querySelectorAll('.cf-node'))
    .find((n) => n.textContent.includes('Coder'));
  expect(coder.classList.contains('cf-node--speaking')).toBe(true);
});

test('a hop the pattern does not contain is not drawn', () => {
  const { container } = render(
    <LivePathways
      agents={[...agents, { id: 'Critic', name: 'Critic', x: 560, y: 40 }]}
      edges={edges}
      loading
      stageOutputs={[
        { step: 1, agent: 'Lead', output: 'plan the module' },
        { step: 2, agent: 'Critic', output: '' },
      ]}
    />,
  );
  expect(container.querySelector('.cf-edge--hot')).toBeNull();
  expect(container.querySelector('.cf-edge__msg')).toBeNull();
});

test('an explicit from/to pair is used when the stream names both ends', () => {
  const { container } = render(
    <LivePathways
      agents={agents}
      edges={edges}
      loading
      stageOutputs={[
        { step: 1, agent: 'Coder', from: 'Lead', output: '' },
      ]}
      responses={{ Lead: 'ship the patch' }}
    />,
  );
  // Lead has no open stage, so the token text is the completed handoff.
  expect(container.querySelector('.cf-edge__msg').textContent).toBe('ship the patch');
  expect(container.querySelector('path.cf-edge').classList.contains('cf-edge--hot')).toBe(true);
});

test('swarm shows each agent’s own output on the node and draws no arrow', () => {
  const { container } = render(
    <LivePathways
      agents={agents}
      edges={[]}
      loading
      responses={{ Lead: 'independent answer' }}
    />,
  );
  expect(container.querySelector('path.cf-edge')).toBeNull();
  expect(container.querySelector('.cf-node__note').textContent).toBe('independent answer');
});

test('message pathways expose a height handle under the canvas', () => {
  localStorage.removeItem('cf-live-graph-height');
  const { container } = render(
    <LivePathways agents={agents} edges={edges} caption="chain" />,
  );
  const section = container.querySelector('.cf-live-graph');
  const sep = section.querySelector('[role="separator"]');
  const frame = section.querySelector('.cf-graph-resize');
  expect(sep.getAttribute('aria-orientation')).toBe('horizontal');
  expect(sep.getAttribute('aria-label')).toBe('Resize message pathways');
  expect(frame.style.getPropertyValue('--cf-graph-h')).toBe('240px');
  expect(section.querySelector('.cf-graph-area')).not.toBeNull();
  fireEvent.keyDown(sep, { key: 'ArrowDown' });
  expect(frame.style.getPropertyValue('--cf-graph-h')).toBe('264px');
});

test('token-only streams light the named agent and ignore finished stages', () => {
  expect(speakingNames(false, { Lead: 'hi' }, [])).toEqual([]);
  expect(speakingNames(true, { Lead: 'hi' }, [])).toEqual(['Lead']);
  expect(speakingNames(true, { Lead: 'done', Coder: '…' }, [
    { agent: 'Lead', output: 'done' },
    { agent: 'Coder', output: '' },
  ])).toEqual(['Coder']);
});
