import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [
  { id: 'lead', name: 'Lead', model: 'claude-3-5-sonnet', role: 'Plan' },
  { id: 'coder', name: 'Coder', model: 'qwen2.5-coder', role: 'Write code' },
];

function renderWorkspace(props = {}) {
  return render(
    <Workspace patternName="Router" agents={agents} onConfigure={() => {}} {...props} />,
  );
}

test('the Agents tab lists agents as rows with Agent / Model / Role columns', () => {
  const { container } = renderWorkspace();
  fireEvent.click(screen.getByRole('tab', { name: /Agents/i }));

  // Column headers present.
  ['Agent', 'Model', 'Role'].forEach((h) =>
    expect(screen.getByRole('columnheader', { name: h })).toBeTruthy());

  // One row per agent (plus the header row) with the agent's fields.
  const rows = container.querySelectorAll('.cf-agentlist__row');
  expect(rows).toHaveLength(agents.length);
  expect(screen.getByText('Lead')).toBeTruthy();
  expect(screen.getByText('qwen2.5-coder')).toBeTruthy();
  expect(screen.getByText('Write code')).toBeTruthy();
});

test('prefers live activeAgents when present', () => {
  const { container } = renderWorkspace({
    activeAgents: [{ name: 'live-scout', model: 'gemma-2b', role: 'Scout' }],
  });
  fireEvent.click(screen.getByRole('tab', { name: /Agents/i }));
  expect(container.querySelectorAll('.cf-agentlist__row')).toHaveLength(1);
  expect(screen.getByText('live-scout')).toBeTruthy();
});
