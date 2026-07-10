import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import PatternRoutingModal from './PatternRoutingModal';
import { allowListGap } from './routingNotes';

const ROSTER = [
  { id: 'architect', name: 'architect' },
  { id: 'scout', name: 'scout' },
  { id: 'synthesis', name: 'synthesis' },
];

test('allowListGap: empty list means full roster runs (no exclusions)', () => {
  expect(allowListGap(ROSTER, [])).toHaveLength(0);
});

test('allowListGap: agents outside the list are excluded, synthesizer kept', () => {
  const gap = allowListGap(ROSTER, ['architect'], 'synthesis');
  expect(gap.map((a) => a.name)).toEqual(['scout']);
});

test('popup flags agents excluded by the fetched allow-list', async () => {
  // cascade is orchestrator's base mode; list allows only architect (+ synth).
  const fetchAllowList = jest.fn(() =>
    Promise.resolve({ agents: ['architect'], synthesizer: 'synthesis', edges: [] }),
  );
  render(
    <PatternRoutingModal
      patternId="orchestrator"
      agents={ROSTER}
      onClose={() => {}}
      fetchAllowList={fetchAllowList}
    />,
  );
  expect(fetchAllowList).toHaveBeenCalledWith('cascade');
  await waitFor(() => expect(screen.getByText(/excluded by the cascade allow-list/i)).toBeTruthy());
  expect(screen.getByText(/1 agent excluded/i)).toBeTruthy();
});

test('popup shows a soft note when the allow-list fetch fails', async () => {
  const fetchAllowList = jest.fn(() => Promise.reject(new Error('offline')));
  render(
    <PatternRoutingModal
      patternId="orchestrator"
      agents={ROSTER}
      onClose={() => {}}
      fetchAllowList={fetchAllowList}
    />,
  );
  await waitFor(() => expect(screen.getByText(/Couldn.t reach the coordinator/i)).toBeTruthy());
});
