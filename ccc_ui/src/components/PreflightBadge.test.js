/**
 * Pre-flight badge state derivation: it must surface a context-overflow as a
 * loud red warning (the architect-overflow case this feature exists to catch),
 * a clean "fits" otherwise, and degrade visibly when the scan is unavailable.
 */
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import PreflightBadge from './PreflightBadge';

const overflow = {
  estimated_tokens: 1930,
  would_overrun: false,
  would_exceed_context: true,
  agent_estimates: {
    architect: { prompt_tokens: 1930, context_window: 1024,
                 prompt_overflow: true, gen_truncated: true, expected_tokens: 1930 },
  },
};

const fits = {
  estimated_tokens: 320,
  would_overrun: false,
  would_exceed_context: false,
  agent_estimates: {
    architect: { prompt_tokens: 120, context_window: 4096,
                 prompt_overflow: false, gen_truncated: false, expected_tokens: 320 },
  },
};

test('flags a prompt that overflows an agent context slot', () => {
  render(<PreflightBadge preflight={overflow} checking={false} error={null} />);
  expect(screen.getByText(/architect prompt 1930 > 1024-tok slot/i)).toBeInTheDocument();
});

test('shows a fits estimate when everything is within budget and context', () => {
  render(<PreflightBadge preflight={fits} checking={false} error={null} />);
  expect(screen.getByText(/≈320 tok · fits/i)).toBeInTheDocument();
});

test('shows scanning while a check is in flight', () => {
  render(<PreflightBadge preflight={null} checking error={null} />);
  expect(screen.getByText(/scanning/i)).toBeInTheDocument();
});

test('degrades to a visible notice when the scan fails (never silent)', () => {
  render(<PreflightBadge preflight={null} checking={false} error={new Error('boom')} />);
  expect(screen.getByText(/scan unavailable/i)).toBeInTheDocument();
});

test('renders nothing when idle with no prompt scanned yet', () => {
  const { container } = render(
    <PreflightBadge preflight={null} checking={false} error={null} />,
  );
  expect(container).toBeEmptyDOMElement();
});
