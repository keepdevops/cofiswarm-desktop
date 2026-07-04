import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [{ id: 'a', name: 'Lead', model: 'm', role: 'r' }];
const bubbles = (c) => c.querySelectorAll('.cf-msg');

function renderWorkspace(props = {}) {
  return render(<Workspace patternName="Router" agents={agents} onConfigure={() => {}} {...props} />);
}

test('+ New Session clears the transcript back to a fresh greeting', () => {
  const { container } = renderWorkspace();
  // greeting only
  expect(bubbles(container)).toHaveLength(1);

  // send a prompt (offline demo → user bubble + coordinator reply)
  fireEvent.change(screen.getByPlaceholderText(/Ask the coordinator/i), { target: { value: 'hi' } });
  fireEvent.click(screen.getByRole('button', { name: /Send/i }));
  expect(bubbles(container).length).toBeGreaterThan(1);

  fireEvent.click(screen.getByRole('button', { name: /New Session/i }));
  expect(bubbles(container)).toHaveLength(1);              // reset to greeting
  expect(screen.getByText(/Research & Strategy Session #2/)).toBeTruthy(); // numbered

});

test('+ New Session clears the live coordinator session via onClearSession', () => {
  const onClearSession = jest.fn();
  renderWorkspace({ onClearSession });
  fireEvent.click(screen.getByRole('button', { name: /New Session/i }));
  expect(onClearSession).toHaveBeenCalledTimes(1);
});
