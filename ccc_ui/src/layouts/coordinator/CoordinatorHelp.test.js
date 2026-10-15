import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import CoordinatorHelp from './CoordinatorHelp';

test('renders nothing when closed', () => {
  const { container } = render(<CoordinatorHelp open={false} onClose={() => {}} />);
  expect(container.firstChild).toBeNull();
});

test('lists the operator steps and closes', () => {
  const onClose = jest.fn();
  render(<CoordinatorHelp open onClose={onClose} />);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByText(/Launch Agent Swarm/)).toBeInTheDocument();
  expect(screen.getByText(/kv_pressure/)).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Close help'));
  expect(onClose).toHaveBeenCalled();
});
