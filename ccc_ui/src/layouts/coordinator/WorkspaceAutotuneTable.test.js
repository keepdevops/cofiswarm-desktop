import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAutotune } from './useAutotune';
import WorkspaceAutotuneTable from './WorkspaceAutotuneTable';
import { REASON_MAP_NOT_IN, REASON_ALREADY_UNDER } from './coordinatorAutotuneGate';
import { readHostMemoryMap, growUntilOver, fittingRoster } from './autotuneMapFixture';

const MAP = readHostMemoryMap();
const OVER = growUntilOver(MAP);
const FIT = fittingRoster();

function Editor({ agents, models, hostMemory }) {
  const [list, setList] = useState(agents);
  const api = useAutotune({
    agents: list, setAgents: setList, models, hostMemory, activeMode: null, deployedAgents: [],
  });
  return (
    <>
      <WorkspaceAutotuneTable
        agents={list}
        plan={api.autotune}
        models={models}
        mapReady={hostMemory?.ok === true}
        onChange={api.editProposal}
        onDelete={api.dropProposal}
        onAppend={api.appendProposal}
        onApply={api.applyAutotune}
      />
      <output data-testid="plan">{JSON.stringify(api.autotune?.tuned || {})}</output>
    </>
  );
}

test('Workspace agents render one row per tuned agent', () => {
  render(<Editor agents={OVER.agents} models={OVER.models} hostMemory={MAP} />);
  const table = screen.getByRole('table', { name: 'Auto-tune plan' });
  const bodyRows = table.querySelectorAll('tbody tr');
  const tuned = JSON.parse(screen.getByTestId('plan').textContent);
  expect(bodyRows.length).toBe(Object.keys(tuned).length);
  expect(bodyRows.length).toBeGreaterThan(0);
  expect(screen.getByRole('columnheader', { name: 'Agent' })).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: 'Proposed context' })).toBeTruthy();
});

test('changing a proposed cell updates the plan Apply would send', () => {
  render(<Editor agents={OVER.agents} models={OVER.models} hostMemory={MAP} />);
  const input = screen.getAllByLabelText(/Proposed context for/)[0];
  fireEvent.change(input, { target: { value: '2048' } });
  fireEvent.blur(input);
  const tuned = JSON.parse(screen.getByTestId('plan').textContent);
  expect(Object.values(tuned).some((entry) => entry.context === 2048)).toBe(true);
});

test('deleting a row drops that agent from the plan', () => {
  render(<Editor agents={OVER.agents} models={OVER.models} hostMemory={MAP} />);
  const before = JSON.parse(screen.getByTestId('plan').textContent);
  const id = Object.keys(before)[0];
  fireEvent.click(screen.getAllByRole('button', { name: /Remove .* from auto-tune plan/ })[0]);
  const after = JSON.parse(screen.getByTestId('plan').textContent);
  expect(after[id]).toBeUndefined();
});

test('append adds a workspace agent that was not in the plan', () => {
  const extra = {
    id: 'extra', name: 'Extra', model: FIT.models[0].path, backend: 'llama', context: 2048,
  };
  const agents = [...FIT.agents, extra];
  render(<Editor agents={agents} models={FIT.models} hostMemory={MAP} />);
  expect(screen.queryByRole('cell', { name: 'Extra' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Add agent to auto-tune plan'), { target: { value: 'extra' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add to plan' }));
  const tuned = JSON.parse(screen.getByTestId('plan').textContent);
  expect(tuned.extra).toBeTruthy();
  expect(screen.getByRole('cell', { name: 'Extra' })).toBeTruthy();
});

test('map missing disables append, delete, and change and names the reason', () => {
  render(<Editor agents={FIT.agents} models={FIT.models} hostMemory={null} />);
  expect(screen.getByText(REASON_MAP_NOT_IN)).toBeTruthy();
  expect(screen.getByLabelText('Add agent to auto-tune plan').disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Add to plan' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: /Auto-tune to fit budget/ }).disabled).toBe(true);
  expect(screen.getByRole('table', { name: 'Auto-tune plan' }).querySelectorAll('tbody tr')).toHaveLength(0);
});

test('a roster that fits shows already within budget and Apply off', () => {
  render(<Editor agents={FIT.agents} models={FIT.models} hostMemory={MAP} />);
  expect(screen.getByText(REASON_ALREADY_UNDER)).toBeTruthy();
  expect(screen.getByRole('button', { name: /Auto-tune to fit budget/ }).disabled).toBe(true);
});

test('a bad context edit is logged and shown on the row', () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  render(<Editor agents={OVER.agents} models={OVER.models} hostMemory={MAP} />);
  const input = screen.getAllByLabelText(/Proposed context for/)[0];
  fireEvent.change(input, { target: { value: '1000' } });
  fireEvent.blur(input);
  expect(error).toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toMatch(/multiple of 256/);
  error.mockRestore();
});
