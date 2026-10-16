/**
 * Roster API layer stress tests.
 *
 * Tests fetchModeAgents, fetchModes, setActiveMode (and setModeAgents where it is part of a mode switch) across:
 * - All mode types (flat, pipeline, cascade, router)
 * - Every option key combination
 * - Rapid mode switches with interleaved roster saves
 * - Error paths: 400/500, unknown agents in response, stale agents
 * - 100-run concurrency and sequential stress
 */
import {
  setModeAgents,
  fetchModeAgents,
  fetchModes,
  setActiveMode,
} from './swarmApi';

// ---------------------------------------------------------------------------
// Fetch mock helpers
// ---------------------------------------------------------------------------

beforeEach(() => {
  global.fetch = jest.fn();
});

afterEach(() => {
  jest.resetAllMocks();
});

function mockOk(body) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

function mockFail(status, body = {}) {
  return Promise.resolve({
    ok: false,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

const ALL_AGENTS = ['architect', 'programmer', 'reviewer', 'foreman', 'debugger', 'tester'];

// ---------------------------------------------------------------------------
// fetchModeAgents — response normalization
// ---------------------------------------------------------------------------

describe('fetchModeAgents — response normalization', () => {
  it('returns agents array', async () => {
    fetch.mockReturnValue(mockOk({ agents: ['architect', 'programmer'], explicit: true }));
    const data = await fetchModeAgents('flat');
    expect(data.agents).toEqual(['architect', 'programmer']);
    expect(data.explicit).toBe(true);
  });

  it('returns available list', async () => {
    fetch.mockReturnValue(mockOk({ agents: [], available: ALL_AGENTS }));
    const data = await fetchModeAgents('flat');
    expect(data.available).toEqual(ALL_AGENTS);
  });

  it('returns synthesizer field', async () => {
    fetch.mockReturnValue(mockOk({ agents: [], synthesizer: 'reviewer' }));
    const data = await fetchModeAgents('cascade');
    expect(data.synthesizer).toBe('reviewer');
  });

  it('returns order for pipeline', async () => {
    const order = ['architect', 'programmer', 'tester'];
    fetch.mockReturnValue(mockOk({ agents: order, order }));
    const data = await fetchModeAgents('pipeline');
    expect(data.order).toEqual(order);
  });

  it('returns stale list when present', async () => {
    fetch.mockReturnValue(mockOk({ agents: ['ghost'], stale: ['ghost'] }));
    const data = await fetchModeAgents('flat');
    expect(data.stale).toContain('ghost');
  });

  it('throws on non-ok response', async () => {
    fetch.mockReturnValue(mockFail(404));
    await expect(fetchModeAgents('nonexistent')).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// fetchModes + setActiveMode
// ---------------------------------------------------------------------------

describe('fetchModes + setActiveMode', () => {
  it('fetchModes returns mode list', async () => {
    const modes = [
      { name: 'flat', active: true },
      { name: 'pipeline', active: false },
    ];
    fetch.mockReturnValue(mockOk(modes));
    const result = await fetchModes();
    expect(result).toEqual(modes);
  });

  it('setActiveMode sends mode name', async () => {
    fetch.mockReturnValue(mockOk({ active: 'pipeline' }));
    await setActiveMode('pipeline');
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.mode).toBe('pipeline');
  });

  it.each(['flat', 'pipeline', 'cascade', 'router'])(
    'setActiveMode succeeds for mode %s', async (mode) => {
      fetch.mockReturnValue(mockOk({ active: mode }));
      await expect(setActiveMode(mode)).resolves.not.toThrow();
    }
  );

  it('setActiveMode throws on 400 unknown mode', async () => {
    fetch.mockReturnValue(mockFail(400, { error: 'unknown mode: foo' }));
    await expect(setActiveMode('foo')).rejects.toThrow('unknown mode: foo');
  });
});

// ---------------------------------------------------------------------------
// Rapid mode switch + roster save
// ---------------------------------------------------------------------------

describe('Rapid mode switch + roster save', () => {
  const MODES = ['flat', 'pipeline', 'cascade', 'router'];

  it('10 sequential mode switches all succeed', async () => {
    fetch.mockImplementation((url, opts) => {
      const body = opts?.body ? JSON.parse(opts.body) : {};
      return mockOk({ active: body.mode || 'flat' });
    });
    const failures = [];
    for (const mode of [...MODES, ...MODES, 'flat']) {
      try {
        await setActiveMode(mode);
      } catch (e) {
        failures.push(`mode=${mode}: ${e.message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('interleaved mode switch + roster save', async () => {
    let callN = 0;
    fetch.mockImplementation((url) => {
      callN++;
      if (url.includes('/agents')) return mockOk({ agents: ['architect'] });
      return mockOk({ active: 'pipeline' });
    });
    const ops = [];
    for (let i = 0; i < 10; i++) {
      const mode = MODES[i % MODES.length];
      ops.push(setActiveMode(mode));
      ops.push(setModeAgents(mode, ['architect'], {}));
    }
    await expect(Promise.all(ops)).resolves.toHaveLength(20);
  });
});

// ---------------------------------------------------------------------------
// Chaos monkey: malformed server responses
// ---------------------------------------------------------------------------

describe('rosterApi chaos — malformed server responses', () => {
  const MODES = ['flat', 'pipeline', 'cascade', 'router'];

  it('fetchModeAgents survives null json body', async () => {
    fetch.mockReturnValue(Promise.resolve({
      ok: true, status: 200,
      json: async () => null,
      text: async () => 'null',
    }));
    const data = await fetchModeAgents('flat');
    expect(Array.isArray(data.agents)).toBe(true);
  });

  it('fetchModeAgents survives completely empty object', async () => {
    fetch.mockReturnValue(mockOk({}));
    const data = await fetchModeAgents('pipeline');
    expect(Array.isArray(data.agents)).toBe(true);
    expect(Array.isArray(data.available)).toBe(true);
  });

  it('fetchModeAgents: agents field is a number — normalises to empty array', async () => {
    fetch.mockReturnValue(mockOk({ agents: 42, available: 'oops' }));
    const data = await fetchModeAgents('flat');
    expect(data.agents).toEqual([]);
    expect(data.available).toEqual([]);
  });

  it('fetchModes survives non-array response', async () => {
    fetch.mockReturnValue(mockOk({ modes: 'flat' }));
    const modes = await fetchModes();
    expect(Array.isArray(modes)).toBe(true);
  });

  it('fetch throws NetworkError — rejects with message', async () => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchModeAgents('flat')).rejects.toThrow('Failed to fetch');
  });
});

// ---------------------------------------------------------------------------
// Chaos monkey: 100 random response shapes — fetchModeAgents never throws
// ---------------------------------------------------------------------------

describe('rosterApi chaos — 100 random fetchModeAgents response shapes', () => {
  it('normalises every shape without throwing', async () => {
    const failures = [];
    const MODES = ['flat', 'pipeline', 'cascade', 'router'];

    for (let i = 0; i < 100; i++) {
      const shape = Math.floor(Math.random() * 8);
      const body = [
        null,
        {},
        { agents: null },
        { agents: [], available: null, stale: 'ghost' },
        { agents: ['a', 'b'], available: ['c'], stale: ['d'], explicit: true },
        { agents: [1, 2, 3] },                // non-string agent names
        { agents: [], synthesizer: 42 },       // wrong type
        { agents: [], order: 'not-an-array' }, // wrong type
      ][shape];

      const mode = MODES[i % MODES.length];
      fetch.mockReturnValue(mockOk(body));

      let data;
      try {
        data = await fetchModeAgents(mode);
      } catch (e) {
        failures.push(`run ${i} shape=${shape}: threw ${e.message}`);
        continue;
      }

      if (!Array.isArray(data.agents))    failures.push(`run ${i}: agents not array`);
      if (!Array.isArray(data.available)) failures.push(`run ${i}: available not array`);
      if (data.stale !== undefined && !Array.isArray(data.stale)) {
        failures.push(`run ${i}: stale present but not array`);
      }
    }
    expect(failures).toEqual([]);
  });
});
