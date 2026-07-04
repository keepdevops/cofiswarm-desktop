import { computeFit } from './AgentGraph';

test('content smaller than the window renders 1:1 and centered', () => {
  const { scale, offsetX, offsetY } = computeFit({ w: 400, h: 300 }, { w: 800, h: 600 });
  expect(scale).toBe(1);
  expect(offsetX).toBe(200); // (800 - 400) / 2
  expect(offsetY).toBe(150); // (600 - 300) / 2
});

test('oversized content is scaled down to fit the limiting axis', () => {
  const { scale, offsetX, offsetY } = computeFit({ w: 2000, h: 300 }, { w: 800, h: 600 });
  expect(scale).toBeCloseTo(0.4); // width-bound: 800 / 2000
  expect(offsetX).toBe(0);        // fills the width, no horizontal centering
  expect(offsetY).toBeCloseTo((600 - 300 * 0.4) / 2);
});

test('a tall graph is bound by height', () => {
  const { scale } = computeFit({ w: 300, h: 3000 }, { w: 800, h: 600 });
  expect(scale).toBeCloseTo(0.2); // height-bound: 600 / 3000
});

test('never enlarges past 1:1 and tolerates zero-sized inputs', () => {
  expect(computeFit({ w: 100, h: 100 }, { w: 800, h: 600 }).scale).toBe(1);
  expect(computeFit({ w: 0, h: 0 }, { w: 800, h: 600 }).scale).toBe(1);
  expect(computeFit({ w: 500, h: 500 }, { w: 0, h: 0 }).scale).toBe(1);
});
