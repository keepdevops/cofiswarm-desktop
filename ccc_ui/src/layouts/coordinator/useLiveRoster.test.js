import { renderHook } from '@testing-library/react';
import { useLiveRoster } from './useLiveRoster';

const LIVE_ROLES = [{ name: 'architect' }, { name: 'tester' }];

// `online` starts false app-wide until the first health check answers, so the
// hook must not read that initial false as "offline" and mark an empty roster ready.
const base = {
  online: false, onlineKnown: false, pattern: 'orchestrator',
  roles: [], roleModels: {}, configLoaded: false, loadError: '',
};

const names = (agents) => agents.map((a) => a.name);

describe('useLiveRoster before the first health check', () => {
  it('stays empty and not ready while the status is unknown', () => {
    const { result } = renderHook((p) => useLiveRoster(p), { initialProps: base });
    expect(result.current.agents).toEqual([]);
    expect(result.current.rosterReady).toBe(false);
  });

  it('goes straight to the live roster without an empty ready frame', () => {
    const readyCounts = [];
    const { result, rerender } = renderHook((p) => {
      const r = useLiveRoster(p);
      if (r.rosterReady) readyCounts.push(r.agents.length);
      return r;
    }, { initialProps: base });
    rerender({ ...base, online: true, onlineKnown: true });
    expect(result.current.rosterReady).toBe(false);
    rerender({ ...base, online: true, onlineKnown: true, configLoaded: true, roles: LIVE_ROLES });
    expect(result.current.rosterReady).toBe(true);
    expect(names(result.current.agents)).toEqual(['architect', 'tester']);
    expect(readyCounts).not.toContain(0);
  });

  it('is ready with an empty roster once the stack is known to be offline', () => {
    const { result, rerender } = renderHook((p) => useLiveRoster(p), { initialProps: base });
    rerender({ ...base, onlineKnown: true });
    expect(result.current.rosterReady).toBe(true);
    expect(result.current.agents).toEqual([]);
  });

  it('leaves the roster empty when the live load fails', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook((p) => useLiveRoster(p), {
      initialProps: { ...base, online: true, onlineKnown: true, configLoaded: true, loadError: 'boom' },
    });
    expect(result.current.rosterReady).toBe(true);
    expect(result.current.agents).toEqual([]);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('roster left empty'));
    spy.mockRestore();
  });

  it('keeps the old behaviour when onlineKnown is not passed', () => {
    const { result } = renderHook((p) => useLiveRoster(p), {
      initialProps: { ...base, onlineKnown: undefined },
    });
    expect(result.current.rosterReady).toBe(true);
    expect(result.current.agents).toEqual([]);
  });
});
