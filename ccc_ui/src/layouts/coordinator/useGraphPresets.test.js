/**
 * useGraphPresets — the offline gate on the /api/graphs store.
 *
 * Presets live in the coordinator, not the proxy, so every one of these calls
 * 503s when the coordinator is down. refresh/restore/load already returned early
 * on !online; saveAs did not — it fired the doomed POST, logged a generic fetch
 * error, and returned a `false` that GraphPresetBar discards. From the user's
 * seat 💾 Save simply appeared to succeed.
 */
import { act, renderHook } from '@testing-library/react';
import { useGraphPresets } from './useGraphPresets';
import {
  fetchGraphPresets, fetchGraphPreset, saveGraphPreset, deleteGraphPreset,
} from '../../api/graphsApi';

jest.mock('../../api/graphsApi', () => ({
  fetchGraphPresets: jest.fn(),
  fetchGraphPreset: jest.fn(),
  saveGraphPreset: jest.fn(),
  deleteGraphPreset: jest.fn(),
}));

const setters = () => ({ setAgents: jest.fn(), setEdges: jest.fn(), setRounds: jest.fn() });

const mount = (online) => {
  const s = setters();
  return { s, ...renderHook(() => useGraphPresets({ online, ...s })) };
};

const PAYLOAD = { base_mode: 'pipeline', nodes: [], edges: [] };

beforeEach(() => {
  jest.clearAllMocks();
  fetchGraphPresets.mockResolvedValue([]);
  fetchGraphPreset.mockResolvedValue(null);
  saveGraphPreset.mockResolvedValue({ ok: true });
  deleteGraphPreset.mockResolvedValue({ deleted: 'x' });
});

describe('offline — nothing reaches the coordinator', () => {
  test('saveAs does not POST, warns, and reports failure', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = mount(false);

    let ok;
    await act(async () => { ok = await result.current.saveAs('my-graph', PAYLOAD); });

    expect(saveGraphPreset).not.toHaveBeenCalled();
    expect(ok).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('my-graph'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('coordinator offline'));
    warn.mockRestore();
  });

  test('a blocked save does not mark a preset as loaded', async () => {
    // Otherwise the ◆ badge would claim a preset the coordinator never stored,
    // and a later in-place Save would target a name that does not exist.
    const { result } = mount(false);
    await act(async () => { await result.current.saveAs('my-graph', PAYLOAD); });
    expect(result.current.loadedName).toBeNull();
    expect(result.current.loadedBase).toBeNull();
  });

  test('saveAs with load:false saves but does not mark the preset loaded', async () => {
    const { result } = mount(true);
    let ok;
    await act(async () => { ok = await result.current.saveAs('graph-x', PAYLOAD, { load: false }); });
    expect(ok).toBe(true);
    expect(saveGraphPreset).toHaveBeenCalledWith('graph-x', PAYLOAD);
    expect(result.current.loadedName).toBeNull();
    expect(result.current.loadedBase).toBeNull();
  });

  test('saveAs with force:true saves even while offline (launch just confirmed the coordinator)', async () => {
    const { result } = mount(false);
    let ok;
    await act(async () => { ok = await result.current.saveAs('graph-x', PAYLOAD, { force: true, load: false }); });
    expect(ok).toBe(true);
    expect(saveGraphPreset).toHaveBeenCalledWith('graph-x', PAYLOAD);
  });

  test('presetsFetched stays false until a refresh settles', async () => {
    const { result } = mount(true);
    expect(result.current.presetsFetched).toBe(false);

    await act(async () => { await result.current.refresh(); });

    expect(result.current.presetsFetched).toBe(true);
    expect(fetchGraphPresets).toHaveBeenCalled();
  });

  test('a failed list still settles presetsFetched and logs', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    fetchGraphPresets.mockRejectedValue(new Error('down'));
    const { result } = mount(true);

    await act(async () => { await result.current.refresh(); });

    expect(result.current.presetsFetched).toBe(true);
    expect(result.current.presets).toEqual([]);
    expect(error).toHaveBeenCalledWith('useGraphPresets: list failed:', expect.any(Error));
    error.mockRestore();
  });

  test('a restore the caller has superseded does not replace the roster', async () => {
    fetchGraphPreset.mockResolvedValue({
      nodes: [{ name: 'Ghost', model: 'm', x: 0, y: 0 }],
      edges: [{ from: 'Ghost', to: 'Ghost' }],
    });
    const { result, s } = mount(true);

    await act(async () => {
      await result.current.restore('fanout', [{ id: 'Lead', name: 'Lead' }], [], () => false);
    });

    expect(s.setAgents).not.toHaveBeenCalled();
    expect(s.setEdges).not.toHaveBeenCalled();
  });

  test('refresh, restore and load stay gated too', async () => {
    const { result, s } = mount(false);
    await act(async () => {
      await result.current.refresh();
      await result.current.restore('pipeline', []);
      await result.current.load('my-graph', []);
    });
    expect(fetchGraphPresets).not.toHaveBeenCalled();
    expect(fetchGraphPreset).not.toHaveBeenCalled();
    expect(s.setAgents).not.toHaveBeenCalled();
    expect(result.current.loadedName).toBeNull();
  });

  test('load does not GET, warns, and reports failure', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = mount(false);

    let ok;
    await act(async () => { ok = await result.current.load('my-graph', []); });

    expect(fetchGraphPreset).not.toHaveBeenCalled();
    expect(ok).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('my-graph'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('coordinator offline'));
    warn.mockRestore();
  });
});

describe('load reports its outcome so the picker can surface it', () => {
  test('a successful load returns true and marks the preset loaded', async () => {
    fetchGraphPreset.mockResolvedValue({ base_mode: 'cascade', nodes: [], edges: [] });
    const { result } = mount(true);

    let ok;
    await act(async () => { ok = await result.current.load('alpha', []); });

    expect(ok).toBe(true);
    expect(result.current.loadedName).toBe('alpha');
    expect(result.current.loadedBase).toBe('cascade');
  });

  test('a graph listed but missing from the store returns false and logs', async () => {
    // Deleted by another session since the picker was last refreshed.
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    fetchGraphPreset.mockResolvedValue(null);
    const { result } = mount(true);

    let ok;
    await act(async () => { ok = await result.current.load('ghost', []); });

    expect(ok).toBe(false);
    expect(result.current.loadedName).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('not found'));
    error.mockRestore();
  });

  test('a rejected GET returns false and logs', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    fetchGraphPreset.mockRejectedValue(new Error('boom'));
    const { result } = mount(true);

    let ok;
    await act(async () => { ok = await result.current.load('alpha', []); });

    expect(ok).toBe(false);
    expect(error).toHaveBeenCalledWith('useGraphPresets: load failed:', expect.any(Error));
    error.mockRestore();
  });

  test('an empty name is rejected before anything else', async () => {
    const { result } = mount(true);
    let ok;
    await act(async () => { ok = await result.current.load('', []); });
    expect(ok).toBe(false);
    expect(fetchGraphPreset).not.toHaveBeenCalled();
  });
});

describe('online — the gate is not in the way', () => {
  test('saveAs POSTs, marks the preset loaded, and reports success', async () => {
    const { result } = mount(true);

    let ok;
    await act(async () => { ok = await result.current.saveAs('my-graph', PAYLOAD); });

    expect(saveGraphPreset).toHaveBeenCalledWith('my-graph', PAYLOAD);
    expect(ok).toBe(true);
    expect(result.current.loadedName).toBe('my-graph');
    expect(result.current.loadedBase).toBe('pipeline');
  });

  test('a rejected POST still reports failure and logs', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    saveGraphPreset.mockRejectedValue(new Error('boom'));
    const { result } = mount(true);

    let ok;
    await act(async () => { ok = await result.current.saveAs('my-graph', PAYLOAD); });

    expect(ok).toBe(false);
    expect(error).toHaveBeenCalledWith('useGraphPresets: save failed:', expect.any(Error));
    error.mockRestore();
  });

  test('an empty name is rejected before anything else', async () => {
    const { result } = mount(true);
    let ok;
    await act(async () => { ok = await result.current.saveAs('', PAYLOAD); });
    expect(ok).toBe(false);
    expect(saveGraphPreset).not.toHaveBeenCalled();
  });
});

describe('delete removes one named preset', () => {
  test('delete of the loaded name hits only that name and clears the badge', async () => {
    fetchGraphPreset.mockResolvedValue({ base_mode: 'flat', nodes: [], edges: [] });
    const { result } = mount(true);
    await act(async () => { await result.current.load('alpha', []); });

    let ok;
    await act(async () => { ok = await result.current.remove('alpha'); });

    expect(ok).toBe(true);
    expect(deleteGraphPreset).toHaveBeenCalledTimes(1);
    expect(deleteGraphPreset).toHaveBeenCalledWith('alpha');
    expect(result.current.loadedName).toBeNull();
    expect(result.current.loadedBase).toBeNull();
    expect(fetchGraphPresets).toHaveBeenCalled();
  });

  test('delete of a different name leaves the loaded graph alone', async () => {
    fetchGraphPreset.mockResolvedValue({ base_mode: 'flat', nodes: [], edges: [] });
    const { result } = mount(true);
    await act(async () => { await result.current.load('alpha', []); });

    let ok;
    await act(async () => { ok = await result.current.remove('beta'); });

    expect(ok).toBe(true);
    expect(deleteGraphPreset).toHaveBeenCalledWith('beta');
    expect(result.current.loadedName).toBe('alpha');
    expect(result.current.loadedBase).toBe('flat');
  });

  test('an offline delete does not call the store and reports failure', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = mount(false);

    let ok;
    await act(async () => { ok = await result.current.remove('alpha'); });

    expect(ok).toBe(false);
    expect(deleteGraphPreset).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('alpha'));
    warn.mockRestore();
  });

  test('a rejected delete logs and reports failure without clearing a loaded name', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    deleteGraphPreset.mockRejectedValue(new Error('boom'));
    fetchGraphPreset.mockResolvedValue({ base_mode: 'flat', nodes: [], edges: [] });
    const { result } = mount(true);
    await act(async () => { await result.current.load('alpha', []); });

    let ok;
    await act(async () => { ok = await result.current.remove('alpha'); });

    expect(ok).toBe(false);
    expect(result.current.loadedName).toBe('alpha');
    expect(error).toHaveBeenCalledWith('useGraphPresets: delete failed:', expect.any(Error));
    error.mockRestore();
  });
});
