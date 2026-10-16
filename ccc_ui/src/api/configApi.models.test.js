/**
 * fetchModels catalogue resolution.
 *
 * The live proxy scan used to be UNIONED with the static /models.json, which
 * meant a model deleted from disk could never leave the catalogue — and that
 * catalogue is where planModelDowngrades picks auto-tune's swap targets, so the
 * tuner would propose moving an agent onto a .gguf that no longer existed. The
 * first test here is that regression. The static list is now gone entirely:
 * with the proxy down there is no catalogue, and fetchModels says so.
 */
import { fetchModels, invalidateModelsCache } from './configApi';

const originalFetch = global.fetch;

const A = { path: '/m/a.gguf', name: 'a', backend: 'llama', size_bytes: 1e9 };
const B = { path: '/m/b.gguf', name: 'b', backend: 'llama', size_bytes: 2e9 };
const C = { path: '/m/c.gguf', name: 'c', backend: 'llama', size_bytes: 3e9 };

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

/** Mock /api/models. `live: null` = proxy down. A static list would be served
 *  if anything asked for one, so the tests can prove nothing does. */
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

test('an empty live scan is the catalogue — static /models.json is not merged back', () => {
  mockCatalogue({ live: [], static: [A] });
  return fetchModels().then((models) => {
    expect(models).toEqual([]);
    const urls = global.fetch.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.endsWith('/models.json'))).toBe(false);
  });
});

test('an unreachable proxy rejects — /models.json is never consulted', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockCatalogue({ live: null, static: [A, C] });
  await expect(fetchModels()).rejects.toThrow(/proxy unreachable/);
  const urls = global.fetch.mock.calls.map((c) => String(c[0]));
  expect(urls.some((u) => u.endsWith('/models.json'))).toBe(false);
});

test('a non-list response is rejected, not cached', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockCatalogue({ live: { error: 'nope' }, static: [] });
  await expect(fetchModels()).rejects.toThrow(/not a list/);
});
