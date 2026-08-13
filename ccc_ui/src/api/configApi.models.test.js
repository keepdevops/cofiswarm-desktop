/**
 * fetchModels catalogue resolution.
 *
 * The live proxy scan used to be UNIONED with the static /models.json, which
 * meant a model deleted from disk could never leave the catalogue — and that
 * catalogue is where planModelDowngrades picks auto-tune's swap targets, so the
 * tuner would propose moving an agent onto a .gguf that no longer existed. The
 * first test here is that regression.
 */
import { fetchModels, invalidateModelsCache } from './configApi';

const originalFetch = global.fetch;

const A = { path: '/m/a.gguf', name: 'a', backend: 'llama', size_bytes: 1e9 };
const B = { path: '/m/b.gguf', name: 'b', backend: 'llama', size_bytes: 2e9 };
const C = { path: '/m/c.gguf', name: 'c', backend: 'llama', size_bytes: 3e9 };

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

/** Route /api/models vs the static /models.json. `live: null` = proxy down. */
function mockCatalogue({ live, static: staticModels }) {
  global.fetch = jest.fn((url) => {
    if (String(url).endsWith('/models.json')) return ok(staticModels);
    if (live === null) return Promise.reject(new TypeError('fetch failed'));
    return ok(live);
  });
}

beforeEach(() => { invalidateModelsCache(); });
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

test('a non-empty live scan wins outright — a deleted model does NOT come back', () => {
  mockCatalogue({ live: [A, B], static: [A, B, C] });
  return fetchModels().then((models) => {
    expect(models.map((m) => m.path)).toEqual(['/m/a.gguf', '/m/b.gguf']);
    expect(models.find((m) => m.path === C.path)).toBeUndefined();
  });
});

test('an empty live scan falls back to /models.json, loudly', () => {
  // Ambiguous: an empty models dir, or a misconfigured MATRIX_MODELS_DIR.
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockCatalogue({ live: [], static: [A] });
  return fetchModels().then((models) => {
    expect(models.map((m) => m.path)).toEqual(['/m/a.gguf']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('0 models'));
  });
});

test('an unreachable proxy falls back to /models.json silently', () => {
  mockCatalogue({ live: null, static: [A, C] });
  return fetchModels().then((models) => {
    expect(models.map((m) => m.path)).toEqual(['/m/a.gguf', '/m/c.gguf']);
  });
});

test('proxy down and no static list is a hard failure', async () => {
  mockCatalogue({ live: null, static: [] });
  await expect(fetchModels()).rejects.toThrow(/proxy and static fallback both unavailable/);
});

test('the result is cached — a second call does not re-scan', async () => {
  mockCatalogue({ live: [A], static: [] });
  await fetchModels();
  const callsAfterFirst = global.fetch.mock.calls.length;
  await fetchModels();
  expect(global.fetch.mock.calls.length).toBe(callsAfterFirst);
});

test('invalidateModelsCache forces the next call to re-scan', async () => {
  mockCatalogue({ live: [A], static: [] });
  await fetchModels();
  const callsAfterFirst = global.fetch.mock.calls.length;
  invalidateModelsCache();
  await fetchModels();
  expect(global.fetch.mock.calls.length).toBeGreaterThan(callsAfterFirst);
});
