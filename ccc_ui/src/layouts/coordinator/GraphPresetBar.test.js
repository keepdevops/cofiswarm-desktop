/**
 * GraphPresetBar — save failures must reach the user.
 *
 * Presets live in the coordinator's /api/graphs store, so a save fails outright
 * whenever the coordinator is down. useGraphPresets.saveAs reports that by
 * resolving `false` and logging; this bar used to discard that value, clear its
 * busy flag, and leave the graph looking saved when nothing had been written.
 *
 * Rendered inside the real ToastProvider rather than a mock, so these also prove
 * the toast actually reaches the DOM.
 */
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import GraphPresetBar from './GraphPresetBar';
import { ToastProvider } from '../../components/ToastManager';

const setup = (props = {}) => {
  const onSaveGraph = props.onSaveGraph || jest.fn().mockResolvedValue(true);
  const onLoadGraph = props.onLoadGraph || jest.fn();
  render(
    <ToastProvider>
      <GraphPresetBar
        savedGraphs={[{ name: 'alpha' }]}
        onSaveGraph={onSaveGraph}
        onLoadGraph={onLoadGraph}
        launchTarget={{ mode: 'pipeline', kind: 'builtin', baseMode: 'pipeline', autoGraph: false }}
        {...props}
      />
    </ToastProvider>,
  );
  return { onSaveGraph, onLoadGraph };
};

const clickSave = () => fireEvent.click(screen.getByTitle('Save the current graph'));
const pickGraph = (name) => fireEvent.change(
  screen.getByTitle('Load a saved graph'), { target: { value: name } });

afterEach(() => jest.restoreAllMocks());

describe('a failed save is surfaced', () => {
  test('in-place save resolving false raises an error toast naming the graph', async () => {
    const onSaveGraph = jest.fn().mockResolvedValue(false);
    setup({ onSaveGraph, loadedGraphName: 'alpha' });

    clickSave();

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('alpha');
    expect(screen.getByRole('status').textContent).toContain("Couldn't save");
  });

  test('a thrown save is caught, logged, and toasted', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const onSaveGraph = jest.fn().mockRejectedValue(new Error('network down'));
    setup({ onSaveGraph, loadedGraphName: 'alpha' });

    clickSave();

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('network down');
    expect(error).toHaveBeenCalledWith('GraphPresetBar: save threw:', expect.any(Error));
  });

  test('Save As resolving false toasts the name the user typed', async () => {
    jest.spyOn(window, 'prompt').mockReturnValue('  beta  ');
    const onSaveGraph = jest.fn().mockResolvedValue(false);
    setup({ onSaveGraph });

    fireEvent.click(screen.getByText('Save As…'));

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(onSaveGraph).toHaveBeenCalledWith('beta');
    expect(screen.getByRole('status').textContent).toContain('beta');
  });

  test('the button is re-enabled after a failure so the user can retry', async () => {
    const onSaveGraph = jest.fn().mockResolvedValue(false);
    setup({ onSaveGraph, loadedGraphName: 'alpha' });

    clickSave();
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByTitle('Save the current graph').disabled).toBe(false);
  });
});

describe('the happy path stays quiet', () => {
  test('a successful save raises no toast', async () => {
    const onSaveGraph = jest.fn().mockResolvedValue(true);
    setup({ onSaveGraph, loadedGraphName: 'alpha' });

    clickSave();

    await waitFor(() => expect(onSaveGraph).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('cancelling the Save As prompt does not save or toast', async () => {
    jest.spyOn(window, 'prompt').mockReturnValue(null);
    const onSaveGraph = jest.fn();
    setup({ onSaveGraph });

    fireEvent.click(screen.getByText('Save As…'));

    expect(onSaveGraph).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('in-place save keeps the argument-less call shape', async () => {
    // CoordinatorLayout.payloadFor identifies a save over the loaded preset in
    // order to preserve its base_mode; passing a name here would change that.
    const onSaveGraph = jest.fn().mockResolvedValue(true);
    setup({ onSaveGraph, loadedGraphName: 'alpha' });

    clickSave();

    await waitFor(() => expect(onSaveGraph).toHaveBeenCalled());
    expect(onSaveGraph).toHaveBeenCalledWith();
  });

  test('a successful load raises no toast', async () => {
    const onLoadGraph = jest.fn().mockResolvedValue(true);
    setup({ onLoadGraph });
    pickGraph('alpha');
    await waitFor(() => expect(onLoadGraph).toHaveBeenCalledWith('alpha'));
    expect(screen.queryByRole('status')).toBeNull();
  });

test('the placeholder option does not trigger a load', () => {
  const onLoadGraph = jest.fn();
  setup({ onLoadGraph });
  pickGraph('');
  expect(onLoadGraph).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

test('the load list does not claim there are no graphs before the first fetch settles', () => {
  setup({ savedGraphs: [], presetsFetched: false });
  const select = screen.getByTitle('Load a saved graph');
  expect(select.textContent).not.toMatch(/No saved graphs/);
  expect(select.textContent).toMatch(/Loading/);
});
});

describe('a failed load is surfaced', () => {
  test('a load resolving false raises an error toast naming the graph', async () => {
    const onLoadGraph = jest.fn().mockResolvedValue(false);
    setup({ onLoadGraph });

    pickGraph('alpha');

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    const msg = screen.getByRole('status').textContent;
    expect(msg).toContain("Couldn't load");
    expect(msg).toContain('alpha');
    // The load-specific hint — a save can only fail on the store, a load can
    // also name a graph that has since been deleted.
    expect(msg).toContain('no longer exists');
  });

  test('a thrown load is caught, logged, and toasted', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const onLoadGraph = jest.fn().mockRejectedValue(new Error('network down'));
    setup({ onLoadGraph });

    pickGraph('alpha');

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('network down');
    expect(error).toHaveBeenCalledWith('GraphPresetBar: load threw:', expect.any(Error));
  });

  test('a failed load leaves the picker on the placeholder', async () => {
    // loadedGraphName stays null, so the controlled select must not appear to
    // have adopted a graph that was never loaded.
    const onLoadGraph = jest.fn().mockResolvedValue(false);
    setup({ onLoadGraph });

    pickGraph('alpha');

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByTitle('Load a saved graph').value).toBe('');
  });
});

test('label names a built-in mode plainly', () => {
  setup();
  expect(screen.getByText('pipeline').closest('.cf-graph__effmode')).toBeTruthy();
  expect(document.querySelector('.cf-graph__effmode--graph')).toBeNull();
});

test('label marks a graph mode and its base', () => {
  setup({ launchTarget: { mode: 'graph-fanout', kind: 'graph', baseMode: 'flat', autoGraph: true } });
  expect(screen.getByText('graph mode graph-fanout (flat base)')).toBeTruthy();
  expect(document.querySelector('.cf-graph__effmode--graph')).toBeTruthy();
});

test('Save As refuses a reserved name and says so', async () => {
  jest.spyOn(window, 'prompt').mockReturnValue('flat');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { onSaveGraph } = setup();
  fireEvent.click(screen.getByTitle('Save as a new named graph'));
  await waitFor(() => expect(screen.getByText(/"flat" is reserved/)).toBeTruthy());
  expect(onSaveGraph).not.toHaveBeenCalled();
});

describe('Delete removes only the loaded saved graph', () => {
  test('Delete calls back with the loaded name and no other', async () => {
    const onDeleteGraph = jest.fn().mockResolvedValue(true);
    setup({
      onDeleteGraph, loadedGraphName: 'alpha',
      savedGraphs: [{ name: 'alpha' }, { name: 'beta' }],
    });

    fireEvent.click(screen.getByTitle('Delete saved graph alpha'));

    await waitFor(() => expect(onDeleteGraph).toHaveBeenCalledTimes(1));
    expect(onDeleteGraph).toHaveBeenCalledWith('alpha');
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('Delete is disabled until a saved graph is loaded', () => {
    setup({ onDeleteGraph: jest.fn(), savedGraphs: [{ name: 'alpha' }] });
    expect(screen.getByTitle('Delete the loaded saved graph').disabled).toBe(true);
  });

  test('a disabled Delete does not call the store', () => {
    const onDeleteGraph = jest.fn();
    setup({ onDeleteGraph });
    fireEvent.click(screen.getByTitle('Delete the loaded saved graph'));
    expect(onDeleteGraph).not.toHaveBeenCalled();
  });

  test('a failed delete is toasted with the name and does not look saved', async () => {
    const onDeleteGraph = jest.fn().mockResolvedValue(false);
    setup({ onDeleteGraph, loadedGraphName: 'alpha' });

    fireEvent.click(screen.getByTitle('Delete saved graph alpha'));

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    const msg = screen.getByRole('status').textContent;
    expect(msg).toContain("Couldn't delete");
    expect(msg).toContain('alpha');
    expect(msg).not.toContain('beta');
  });

  test('a thrown delete is caught, logged, and toasted', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const onDeleteGraph = jest.fn().mockRejectedValue(new Error('network down'));
    setup({ onDeleteGraph, loadedGraphName: 'alpha' });

    fireEvent.click(screen.getByTitle('Delete saved graph alpha'));

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('network down');
    expect(error).toHaveBeenCalledWith('GraphPresetBar: delete threw:', expect.any(Error));
  });
});

test('Save As refuses the scratch graph- prefix and says so', async () => {
  jest.spyOn(window, 'prompt').mockReturnValue('graph-fanout');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { onSaveGraph } = setup();
  fireEvent.click(screen.getByTitle('Save as a new named graph'));
  await waitFor(() => expect(screen.getByText(/"graph-fanout" is reserved for unsaved launches/)).toBeTruthy());
  expect(onSaveGraph).not.toHaveBeenCalled();
});
