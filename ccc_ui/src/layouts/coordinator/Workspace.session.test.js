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

  fireEvent.click(screen.getByRole('button', { name: /New Prompt/i }));
  expect(bubbles(container)).toHaveLength(1);              // reset to greeting
  expect(screen.getByText(/Prompt Session #2/)).toBeTruthy(); // numbered

});

test('+ New Session clears the live coordinator session via onClearSession', () => {
  const onClearSession = jest.fn();
  renderWorkspace({ onClearSession });
  fireEvent.click(screen.getByRole('button', { name: /New Prompt/i }));
  expect(onClearSession).toHaveBeenCalledTimes(1);
});

const history = [
  { _session_id: 's1', _run_id: 'r1', prompt: 'first ask', _final: 'first answer' },
  { _session_id: 's1', _run_id: 'r2', prompt: 'second ask', _final: 'second answer' },
  { _session_id: 's2', _run_id: 'r3', prompt: 'other session', programmer: 'code here' },
];

test('Sessions switcher lists distinct sessions from history', () => {
  renderWorkspace({ history });
  fireEvent.click(screen.getByRole('button', { name: /Prompt History/i }));
  // Two distinct sessions, labelled by their first prompt.
  expect(screen.getByText(/first ask/)).toBeTruthy();
  expect(screen.getByText(/other session/)).toBeTruthy();
});

test('picking a past session rebuilds the transcript and re-points the session', () => {
  const onSwitchSession = jest.fn();
  const { container } = renderWorkspace({ history, onSwitchSession });
  fireEvent.click(screen.getByRole('button', { name: /Prompt History/i }));
  fireEvent.click(screen.getByText(/first ask/));

  expect(onSwitchSession).toHaveBeenCalledWith('s1');
  // greeting + 2 prompts + 2 replies = 5 bubbles
  expect(bubbles(container)).toHaveLength(5);
  expect(screen.getByText(/second answer/)).toBeTruthy();
});

test('switcher is absent when there is no history', () => {
  renderWorkspace();
  expect(screen.queryByRole('button', { name: /Prompt History/i })).toBeNull();
});

test('workspace header action buttons keep their labels and order', () => {
  const { container } = renderWorkspace({ history, onLaunch: () => {}, onShutdown: () => {} });
  const back = container.querySelector('.cf-workspace__top .cf-workspace__back');
  expect(back.textContent.replace(/\s+/g, ' ').trim()).toBe('← Configure Agents');
  const buttons = [...container.querySelectorAll('.cf-workspace__actions button')];
  expect(buttons.map((b) => b.textContent.replace(/\s+/g, ' ').trim())).toEqual([
    '⟲ Prompt History 2',
    '🚀 Launch Agent Swarm',
    '⏹ Shutdown Agent Swarm',
    '+ New Prompt',
  ]);
  [back, ...buttons].forEach((b) => expect(b.classList.contains('cf-btn')).toBe(true));
  // Past-session rows live in the menu, not in the header button row.
  expect(container.querySelectorAll('.cf-sessions__item')).toHaveLength(0);
});

const REPLY = 'The previous reply stays visible on the pathways.';

test('New Prompt on a new named graph drops the previous prompt after an agent add', () => {
  const onClearSession = jest.fn();
  const history = [
    { _session_id: 's1', _run_id: 'r1', prompt: 'kept in history', _final: 'kept answer' },
  ];
  const props = {
    onConfigure: () => {},
    onClearSession,
    history,
    responses: { Lead: REPLY },
    finalAnswer: REPLY,
    modes: [
      { name: 'flat', kind: 'builtin' },
      { name: 'graph-fanout', kind: 'graph', base_mode: 'flat' },
      { name: 'prompt-clear-check', kind: 'graph', base_mode: 'cascade' },
    ],
  };
  const { container, rerender } = render(
    <Workspace patternName="Orchestrator" agents={agents} edges={[]} activeMode="flat" {...props} />,
  );
  fireEvent.change(screen.getByPlaceholderText(/Ask the coordinator/i), {
    target: { value: 'previous prompt about hash maps' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Send/i }));
  expect(screen.getByText('previous prompt about hash maps')).toBeTruthy();
  expect(screen.getByText(REPLY)).toBeTruthy();

  const added = [...agents, { id: 'b', name: 'Scout', model: 'm', role: 'r' }];
  const edges = [{ id: 'e1', from: 'a', to: 'b' }];
  // A different, already-saved graph must keep the transcript.
  rerender(
    <Workspace patternName="Orchestrator" agents={added} edges={edges}
      activeMode="graph-fanout" createdGraph={null} {...props} />,
  );
  expect(screen.getByText('previous prompt about hash maps')).toBeTruthy();
  expect(screen.getByText(REPLY)).toBeTruthy();

  rerender(
    <Workspace patternName="prompt-clear-check" agents={added} edges={edges}
      activeMode="prompt-clear-check" createdGraph="prompt-clear-check" {...props} />,
  );
  expect(screen.queryByText('previous prompt about hash maps')).toBeNull();
  expect(screen.queryByText(REPLY)).toBeNull();
  expect(screen.queryByText(/offline demo/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /New Prompt/i }));
  expect(screen.queryByText('previous prompt about hash maps')).toBeNull();
  expect(screen.queryByText(REPLY)).toBeNull();
  expect(bubbles(container)).toHaveLength(1);
  expect(screen.getByRole('button', { name: /Prompt History/i })).toBeTruthy();
  expect(onClearSession).toHaveBeenCalled();
});

test('agents tab shows the auto-tune plan for the workspace roster', () => {
  renderWorkspace({
    autotunePlan: {
      reason: 'already within budget', alreadyUnder: true, feasible: true,
      tuned: {}, from: {}, advice: [],
    },
    mapReady: false,
  });
  fireEvent.click(screen.getByRole('tab', { name: /Live Statistics/i }));
  expect(screen.getByRole('table', { name: 'Auto-tune plan' })).toBeTruthy();
  expect(screen.getByText('already within budget')).toBeTruthy();
  expect(screen.getByRole('button', { name: /Auto-tune to fit budget/ }).disabled).toBe(true);
});
