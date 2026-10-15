import { entryToReply, joinAgentReplies } from './workspaceSession';

test('history and the live transcript share one join', () => {
  const record = { architect: 'plan', debugger: 'cause', prompt: 'hidden' };
  const joined = '**architect**\nplan\n\n**debugger**\ncause';
  expect(joinAgentReplies(record)).toBe(joined);
  expect(entryToReply(record)).toBe(joined);
});

test('a synthesized final replaces the agent blocks', () => {
  expect(entryToReply({ _final: 'done', architect: 'plan' })).toBe('done');
});

test('one agent is plain text', () => {
  expect(joinAgentReplies({ scout: 'note' })).toBe('note');
});
