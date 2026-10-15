import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ResizableGraph, { measureGraphMax } from './ResizableGraph';

// jsdom has no PointerEvent, so testing-library falls back to a plain Event and
// drops clientY. A MouseEvent subclass keeps the coordinate the drag handler reads.
beforeAll(() => {
  if (typeof window.PointerEvent !== 'function') {
    window.PointerEvent = class PointerEvent extends MouseEvent {};
    global.PointerEvent = window.PointerEvent;
  }
});

beforeEach(() => localStorage.clear());

const frameOf = (c) => c.querySelector('.cf-graph-resize');
const cssH = (c) => frameOf(c).style.getPropertyValue('--cf-graph-h');

test('renders a horizontal separator under the graph', () => {
  render(<ResizableGraph><div className="cf-graph-area">GRAPH</div></ResizableGraph>);
  expect(screen.getByText('GRAPH')).toBeTruthy();
  const sep = screen.getByRole('separator');
  expect(sep.getAttribute('aria-orientation')).toBe('horizontal');
  expect(sep.getAttribute('aria-label')).toBe('Resize graph');
});

test('arrow keys resize the graph height', () => {
  const { container } = render(
    <ResizableGraph initial={240}><div className="cf-graph-area" /></ResizableGraph>,
  );
  const sep = screen.getByRole('separator');
  expect(cssH(container)).toBe('240px');
  fireEvent.keyDown(sep, { key: 'ArrowDown' });
  expect(cssH(container)).toBe('264px');
  fireEvent.keyDown(sep, { key: 'ArrowUp' });
  expect(cssH(container)).toBe('240px');
});

test('clamps to the minimum height', () => {
  const { container } = render(
    <ResizableGraph initial={170} min={160}><div className="cf-graph-area" /></ResizableGraph>,
  );
  fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowUp' });
  expect(cssH(container)).toBe('160px');
});

test('dragging the handle grows the canvas and persists the height', () => {
  const { container } = render(
    <ResizableGraph initial={240} storageKey="cf-live-graph-height">
      <div className="cf-graph-area" />
    </ResizableGraph>,
  );
  const sep = screen.getByRole('separator');
  fireEvent.pointerDown(sep, { clientY: 300, pointerId: 1 });
  fireEvent.pointerMove(sep, { clientY: 460 });
  expect(cssH(container)).toBe('400px');
  fireEvent.pointerUp(sep);
  expect(localStorage.getItem('cf-live-graph-height')).toBe('400');
});

test('restores a persisted height', () => {
  localStorage.setItem('cf-live-graph-height', '480');
  const { container } = render(
    <ResizableGraph initial={240}><div className="cf-graph-area" /></ResizableGraph>,
  );
  expect(cssH(container)).toBe('480px');
});

test('measureGraphMax keeps a transcript floor and ignores a non-session frame', () => {
  const session = document.createElement('div');
  session.className = 'cf-session';
  const frame = document.createElement('div');
  const area = document.createElement('div');
  area.className = 'cf-graph-area';
  const body = document.createElement('div');
  body.className = 'cf-session__body';
  frame.appendChild(area);
  session.append(frame, body);
  Object.defineProperty(session, 'clientHeight', { value: 800 });
  Object.defineProperty(session, 'scrollHeight', { value: 800 });
  Object.defineProperty(area, 'clientHeight', { value: 240 });
  Object.defineProperty(body, 'clientHeight', { value: 400 });
  expect(measureGraphMax(frame, 1200, 160)).toBe(520);
  expect(measureGraphMax(frame, 400, 160)).toBe(400);
  expect(measureGraphMax(document.createElement('div'), 1200, 160)).toBe(1200);
});
