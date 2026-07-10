import { clampToPack } from './AgentGraph';
import { NODE_W, NODE_H } from './coordinatorData';

// Pack of two nodes; the third is the one being dragged. Leash = one pack-extent
// beyond the others' bounding box, with a NODE_W*2 / NODE_H*3 floor.
const agents = [
  { id: 'a', x: 0, y: 0 },
  { id: 'b', x: 200, y: 0 }, // others' box: x∈[0,390], y∈[0,74]
];

test('within the leash: position passes through unchanged', () => {
  expect(clampToPack(agents, 'c', 100, 20)).toEqual({ x: 100, y: 20 });
});

test('far-left drag is clamped to one pack-extent beyond the pack', () => {
  // others' width = 390 → leashX = max(390, NODE_W*2). min allowed x = minX - leashX.
  const leashX = Math.max(390, NODE_W * 2);
  const { x } = clampToPack(agents, 'c', -100000, 0);
  expect(x).toBe(0 - leashX);
});

test('far-right drag is clamped by the node right edge', () => {
  const leashX = Math.max(390, NODE_W * 2);
  const { x } = clampToPack(agents, 'c', 100000, 0);
  expect(x).toBe(390 - NODE_W + leashX);
});

test('vertical uses the NODE_H*3 floor for a flat pack', () => {
  const leashY = Math.max(74, NODE_H * 3); // 222
  const { y } = clampToPack(agents, 'c', 0, -100000);
  expect(y).toBe(0 - leashY);
});

test('single node (no others) is a no-op', () => {
  expect(clampToPack([{ id: 'solo', x: 5, y: 6 }], 'solo', 9999, 9999)).toEqual({ x: 9999, y: 9999 });
});
