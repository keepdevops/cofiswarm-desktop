/**
 * RiskAdvisor rendering branches.
 *
 * The component is unchanged by the auto-tune staleness fix — these tests pin
 * the contract it relies on, namely that a null `tunedPlan` collapses the panel
 * entirely instead of showing a resolved "Auto-tune applied" view. That is what
 * makes correct invalidation upstream (useAutotune) actually reach the user.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import RiskAdvisor from './RiskAdvisor';

const lowRisk = { band: { id: 'low', label: 'Low' }, totalRamGb: 8, ramTotalGb: 32, groups: [] };
const highRisk = {
  band: { id: 'high', label: 'High' }, totalRamGb: 40, ramTotalGb: 32,
  blockedGroups: [{ key: 'g1', modelLabel: 'coder-32b', engine: 'llama', perAgentCtx: 90000, parallel: 2, rawCtx: 180000, kvGb: 20 }],
  warnGroups: [], groups: [],
};

const plan = (label) => ({
  feasible: true, alreadyUnder: false, afterGb: 24, tuned: { n0: { context: 4096 } },
  modelSwapCount: 0, advice: [],
  perGroupChanges: [{ modelLabel: label, engine: 'llama', fromCtx: 90000, toCtx: 4096, agents: ['a0'] }],
});

test('LOW risk with no sticky plan renders nothing — the post-delete state', () => {
  const { container } = render(
    <RiskAdvisor risk={lowRisk} autotune={plan('coder-32b')} tunedPlan={null} />);
  expect(container.innerHTML).toBe('');
});

test('LOW risk with a sticky plan renders the resolved "applied" view', () => {
  render(<RiskAdvisor risk={lowRisk} autotune={null} tunedPlan={plan('coder-32b')} />);
  expect(screen.getByLabelText('Auto-tune result')).toBeTruthy();
  expect(screen.getByText(/Auto-tune applied/)).toBeTruthy();
});

test('an active band renders the LIVE plan, not the sticky one', () => {
  // If these ever swapped, a stale table would outrank a fresh one.
  render(<RiskAdvisor risk={highRisk} autotune={plan('fresh-model')} tunedPlan={plan('stale-model')} />);
  expect(screen.getByLabelText('Memory risk advisor')).toBeTruthy();
  expect(screen.getByText('fresh-model')).toBeTruthy();
  expect(screen.queryByText('stale-model')).toBeNull();
});

test('an infeasible plan disables the tune button rather than hiding the panel', () => {
  const infeasible = { feasible: false, alreadyUnder: false, tuned: {}, perGroupChanges: [], advice: ['too heavy'] };
  render(<RiskAdvisor risk={highRisk} autotune={infeasible} tunedPlan={null} />);
  expect(screen.getByText('Auto-tune unavailable')).toBeTruthy();
  expect(screen.getByText('too heavy')).toBeTruthy();
});
