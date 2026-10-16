/**
 * Message pathways can be moved and zoomed: drag pans, the buttons zoom about
 * the centre, Fit restores the scale-to-fit view, and a new node set refits.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import LivePathways from './LivePathways';
import { zoomAt, VIEW_FIT, ZOOM_MAX } from './useGraphViewport';

// jsdom has no PointerEvent; a MouseEvent subclass keeps clientX/button.
beforeAll(() => {
  if (typeof window.PointerEvent !== 'function') {
    window.PointerEvent = class PointerEvent extends MouseEvent {};
    global.PointerEvent = window.PointerEvent;
  }
});

const agents = [
  { id: 'a', name: 'a', x: 0, y: 0 },
  { id: 'b', name: 'b', x: 300, y: 0 },
];
const edges = [{ id: 'e', from: 'a', to: 'b' }];
const canvasStyle = (c) => c.querySelector('.cf-graph-canvas').style;

test('zoomAt keeps the point under the cursor fixed and clamps the zoom', () => {
  const v = zoomAt(VIEW_FIT, 2, 100, 50);
  expect(v).toEqual({ zoom: 2, x: -100, y: -50 });
  // (100 - (-100)) / 2 = 100 → the same content point stays at x=100.
  expect(zoomAt({ zoom: 3, x: 0, y: 0 }, 10, 0, 0).zoom).toBe(ZOOM_MAX);
});

test('dragging the graph pans it and Fit resets it', () => {
  const { container } = render(<LivePathways agents={agents} edges={edges} />);
  const frame = container.querySelector('.cf-graph-pan');
  const left0 = canvasStyle(container).left;
  fireEvent.pointerDown(frame, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(frame, { clientX: 70, clientY: 40 });
  fireEvent.pointerUp(frame);
  expect(canvasStyle(container).left).not.toBe(left0);
  fireEvent.click(screen.getByRole('button', { name: 'Fit graph' }));
  expect(canvasStyle(container).left).toBe(left0);
});

test('zoom buttons scale the canvas', () => {
  const { container } = render(<LivePathways agents={agents} edges={edges} />);
  const t0 = canvasStyle(container).transform;
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(canvasStyle(container).transform).not.toBe(t0);
});

test('a new node set refits the view', () => {
  const { container, rerender } = render(<LivePathways agents={agents} edges={edges} />);
  const t0 = canvasStyle(container).transform;
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  rerender(<LivePathways agents={[...agents, { id: 'c', name: 'c', x: 600, y: 0 }]} edges={edges} />);
  expect(canvasStyle(container).transform).toBe(t0);
});

test('an agent can be dragged on its own, and Reset layout puts it back', () => {
  const { container } = render(<LivePathways agents={agents} edges={edges} />);
  const nodeB = () => [...container.querySelectorAll('.cf-node')].find((n) => n.textContent === 'b');
  const left0 = nodeB().style.left;
  const canvas0 = canvasStyle(container).left;
  const reset = screen.getByRole('button', { name: 'Reset layout' });
  expect(reset.disabled).toBe(true);
  fireEvent.pointerDown(nodeB(), { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
  fireEvent.pointerMove(container.querySelector('.cf-graph-area'), { clientX: 60, clientY: 30 });
  fireEvent.pointerUp(container.querySelector('.cf-graph-area'));
  expect(nodeB().style.left).not.toBe(left0);
  expect(canvasStyle(container).left).toBe(canvas0); // the node moved, not the canvas
  fireEvent.click(reset);
  expect(nodeB().style.left).toBe(left0);
});

test('clicking the graph background does not throw (no onSelect in read-only)', () => {
  const { container } = render(<LivePathways agents={agents} edges={edges} />);
  expect(() => fireEvent.click(container.querySelector('.cf-graph-area'))).not.toThrow();
});
