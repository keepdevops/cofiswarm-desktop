import React from 'react';
import { render, screen } from '@testing-library/react';
import Workspace from './Workspace';

const agents = [{ id: 'a', name: 'Lead', model: 'm', role: 'r' }];
const renderWs = (props) => render(
  <Workspace patternName="Fan-out" agents={agents} onConfigure={() => {}} {...props} />);

test('a graph mode shows the graph badge and its base', () => {
  renderWs({
    activeMode: 'graph-fanout',
    modes: [{ name: 'graph-fanout', kind: 'graph', base_mode: 'flat' }],
  });
  expect(screen.getByText(/◆ graph \(flat base\)/)).toBeTruthy();
});

test('a built-in mode shows no badge', () => {
  renderWs({ activeMode: 'flat', modes: [{ name: 'flat', kind: 'builtin' }] });
  expect(screen.queryByText(/◆ graph/)).toBeNull();
});

test('an unknown mode (not yet listed) shows no badge rather than guessing', () => {
  renderWs({ activeMode: 'graph-new', modes: [] });
  expect(screen.queryByText(/◆ graph/)).toBeNull();
});
