import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ResizableColumns from './ResizableColumns';

// jsdom reports clientWidth 0, so the component falls back to a 900px total for
// the max-width clamp — leaving room to grow from the 300px default.
beforeEach(() => localStorage.clear());

const split = (c) => c.querySelector('.cf-split');
const cssLeft = (c) => split(c).style.getPropertyValue('--cf-left');

test('renders both panels and a vertical separator', () => {
  render(<ResizableColumns left={<div>LEFT</div>} right={<div>RIGHT</div>} />);
  expect(screen.getByText('LEFT')).toBeTruthy();
  expect(screen.getByText('RIGHT')).toBeTruthy();
  expect(screen.getByRole('separator').getAttribute('aria-orientation')).toBe('vertical');
});

test('arrow keys resize the left column', () => {
  const { container } = render(<ResizableColumns left={<div />} right={<div />} initial={300} />);
  const sep = screen.getByRole('separator');
  expect(cssLeft(container)).toBe('300px');
  fireEvent.keyDown(sep, { key: 'ArrowRight' });
  expect(cssLeft(container)).toBe('324px');
  fireEvent.keyDown(sep, { key: 'ArrowLeft' });
  expect(cssLeft(container)).toBe('300px');
});

test('clamps to the minimum width', () => {
  const { container } = render(<ResizableColumns left={<div />} right={<div />} initial={230} min={220} />);
  const sep = screen.getByRole('separator');
  fireEvent.keyDown(sep, { key: 'ArrowLeft' }); // 230 - 24 = 206 → clamped to 220
  expect(cssLeft(container)).toBe('220px');
});

test('restores a persisted width', () => {
  localStorage.setItem('cf-roster-width', '410');
  const { container } = render(<ResizableColumns left={<div />} right={<div />} initial={300} />);
  expect(cssLeft(container)).toBe('410px');
});
