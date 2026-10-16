/**
 * fetchSwarmConfig has no static fallback: /swarm-config.json in public/ was a
 * stale build snapshot, so an offline UI showed a roster nothing was running.
 */
import { fetchSwarmConfig } from './configApi';

const originalFetch = global.fetch;
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

test('returns the roster the proxy serves', async () => {
  global.fetch = jest.fn(() => ok({ agents: [{ name: 'a' }] }));
  await expect(fetchSwarmConfig()).resolves.toEqual({ agents: [{ name: 'a' }] });
});

test('an unreachable proxy rejects with PROXY_UNREACHABLE and never reads a static copy', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  global.fetch = jest.fn(() => Promise.reject(new TypeError('fetch failed')));
  await expect(fetchSwarmConfig()).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' });
  const urls = global.fetch.mock.calls.map((c) => String(c[0]));
  expect(urls.some((u) => u.endsWith('/swarm-config.json'))).toBe(false);
  expect(console.error).toHaveBeenCalled();
});

test('an HTTP error rejects without the unreachable code', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  global.fetch = jest.fn(() => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }));
  const err = await fetchSwarmConfig().catch((e) => e);
  expect(err.message).toMatch(/HTTP 500/);
  expect(err.code).toBeUndefined();
});
