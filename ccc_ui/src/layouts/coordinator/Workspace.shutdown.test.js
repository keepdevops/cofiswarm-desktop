import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [{ id: 'a', name: 'Lead', model: 'm', role: 'r' }];

function renderWorkspace(props = {}) {
  return render(<Workspace patternName="Router" agents={agents} onConfigure={() => {}} {...props} />);
}

test('Shutdown Agent Swarm button renders under Launch and fires onShutdown', () => {
  const onShutdown = jest.fn();
  renderWorkspace({ onLaunch: () => {}, onShutdown });
  const btn = screen.getByRole('button', { name: /Shutdown Agent Swarm/i });
  expect(btn).toBeTruthy();
  fireEvent.click(btn);
  expect(onShutdown).toHaveBeenCalledTimes(1);
});

test('Shutdown button shows "Shutting down…" while in flight', () => {
  renderWorkspace({ onShutdown: () => {}, shuttingDown: true });
  expect(screen.getByRole('button', { name: /Shutting down/i })).toBeTruthy();
});

test('Shutdown is disabled only when no onShutdown handler is wired', () => {
  renderWorkspace({});
  expect(screen.getByRole('button', { name: /Shutdown Agent Swarm/i }).disabled).toBe(true);
});

test('Shutdown error surfaces inline', () => {
  renderWorkspace({ onShutdown: () => {}, shutdownError: 'boom' });
  expect(screen.getByText(/Shutdown error: boom/i)).toBeTruthy();
});
