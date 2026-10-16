/**
 * The Workspace DAG follows the active mode: switching the Orchestration
 * dropdown redraws it from that mode's coordinator config (or role picks),
 * instead of leaving the Configure canvas on screen.
 */
import { modeGraphView } from './workspaceModeGraph';

const canvas = [
  { id: 'lead', name: 'lead', model: 'm1', x: 10, y: 20 },
  { id: 'coder', name: 'coder', model: 'm2', x: 300, y: 20 },
  { id: 'tester', name: 'tester', x: 600, y: 20 },
];
const modes = [
  { name: 'flat', kind: 'builtin', description: 'All in parallel' },
  { name: 'pipeline', kind: 'builtin' },
  { name: 'cascade', kind: 'builtin' },
  { name: 'router', kind: 'builtin' },
  { name: 'graph-fanout', kind: 'graph', base_mode: 'flat' },
  { name: 'critic_debate', backend: 'python' },
  { name: 'map_reduce', backend: 'python' },
];
const pairs = (v) => v.edges.map((e) => `${e.from}->${e.to}`).sort();
const view = (mode, extra = {}) => modeGraphView({ mode, modes, canvasAgents: canvas, ...extra });

test('no mode, an unlisted mode, or an unloaded C++ config falls back to the canvas', () => {
  expect(view(null)).toBeNull();
  expect(view('graph-new')).toBeNull();
  expect(view('flat')).toBeNull();
});

test('flat draws its agents with no edges and the mode description', () => {
  const v = view('flat', { cfg: { agents: ['lead', 'coder'] } });
  expect(v.agents.map((a) => a.name)).toEqual(['lead', 'coder']);
  expect(v.edges).toEqual([]);
  expect(v.caption).toBe('All in parallel');
  expect(v.agents[0].model).toBe('m1'); // canvas data carried over
});

test('pipeline chains the stage order, then hands to the synthesizer', () => {
  const v = view('pipeline', { cfg: { agents: ['coder', 'tester'], synthesizer: 'lead' } });
  expect(pairs(v)).toEqual(['coder->tester', 'tester->lead']);
});

test('cascade fans every worker into a configured synthesizer', () => {
  const v = view('cascade', { cfg: { agents: ['lead', 'coder', 'tester'], synthesizer: 'lead' } });
  expect(pairs(v)).toEqual(['coder->lead', 'tester->lead']);
});

test('cascade without a synthesizer is parallel only', () => {
  expect(view('cascade', { cfg: { agents: ['lead', 'coder'] } }).edges).toEqual([]);
});

test('router routes from the planning-tagged agent, like the coordinator', () => {
  const v = view('router', {
    cfg: { agents: ['lead', 'coder', 'tester'] },
    liveAgents: [{ name: 'coder', tags: ['planning'] }],
  });
  expect(pairs(v)).toEqual(['coder->lead', 'coder->tester']);
});

test('a graph mode draws its saved edges and keeps canvas positions', () => {
  const v = view('graph-fanout', {
    cfg: { agents: ['lead', 'coder'], edges: [{ from: 'lead', to: 'coder' }] },
  });
  expect(pairs(v)).toEqual(['lead->coder']);
  expect(v.agents.find((a) => a.name === 'coder')).toMatchObject({ x: 300, y: 20 });
  expect(v.caption).toMatch(/flat base/);
});

test('critic_debate draws the role pair as a loop', () => {
  const v = view('critic_debate', {
    roleParams: { generator: 'coder', critic: 'tester' }, liveAgents: canvas,
  });
  expect(pairs(v)).toEqual(['coder->tester', 'tester->coder']);
});

test('a Python mode without roles shows the live agents with no edges', () => {
  const v = view('map_reduce', { liveAgents: canvas });
  expect(v.agents).toHaveLength(3);
  expect(v.edges).toEqual([]);
});
