/**
 * Message pathways can be detached into a floating window, moved by its title
 * bar, kept on screen, and docked back; its spot persists for next time.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import LivePathways from './LivePathways';
import { keepOnScreen } from './FloatingPanel';

// jsdom has no PointerEvent; a MouseEvent subclass keeps clientX/button.
beforeAll(() => {
  if (typeof window.PointerEvent !== 'function') {
    window.PointerEvent = class PointerEvent extends MouseEvent {};
    global.PointerEvent = window.PointerEvent;
  }
});
beforeEach(() => localStorage.clear());

const agents = [{ id: 'a', name: 'a', x: 0, y: 0 }, { id: 'b', name: 'b', x: 300, y: 0 }];
const edges = [{ id: 'e', from: 'a', to: 'b' }];
const panel = () => screen.getByRole('dialog', { name: 'Message pathways' });

test('keepOnScreen leaves the title bar reachable', () => {
  const r = keepOnScreen({ x: 5000, y: -50, w: 400, h: 300 }, 1200, 800);
  expect(r.x).toBeLessThanOrEqual(1200 - 80);
  expect(r.y).toBe(0);
  expect(keepOnScreen({ x: 0, y: 0, w: 10, h: 10 }, 1200, 800)).toMatchObject({ w: 320, h: 220 });
});

test('Detach floats the graph, Dock puts it back', () => {
  const { container } = render(
    <div className="layout-coordinator"><LivePathways agents={agents} edges={edges} /></div>);
  fireEvent.click(screen.getByRole('button', { name: 'Detach graph' }));
  expect(panel().querySelector('.cf-node')).toBeTruthy();
  // Portalled into the layout root, so the --cf-* tokens still apply.
  expect(panel().parentElement).toBe(container.querySelector('.layout-coordinator'));
  expect(screen.getByText(/Message pathways is detached/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Detach graph' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dock Message pathways' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(container.querySelector('.cf-graph-resize .cf-node')).toBeTruthy();
});

test('dragging the title bar moves the window and remembers where', () => {
  const { unmount } = render(<LivePathways agents={agents} edges={edges} />);
  fireEvent.click(screen.getByRole('button', { name: 'Detach graph' }));
  const bar = panel().querySelector('.cf-float__bar');
  const left0 = parseFloat(panel().style.left);
  const top0 = parseFloat(panel().style.top);
  fireEvent.pointerDown(bar, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(bar, { clientX: 40, clientY: 160 });
  fireEvent.pointerUp(bar);
  expect(parseFloat(panel().style.left)).toBe(left0 - 60);
  expect(parseFloat(panel().style.top)).toBe(top0 + 60);
  unmount();
  render(<LivePathways agents={agents} edges={edges} />);
  fireEvent.click(screen.getByRole('button', { name: 'Detach graph' }));
  expect(parseFloat(panel().style.left)).toBe(left0 - 60);
});
