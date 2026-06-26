/**
 * Session file workspace API client tests. Verifies each helper POSTs the
 * sessionId-scoped body to the right endpoint and throws loudly on non-2xx.
 */
import { listDir, readFile, writeFile, copyFile, filesHealth } from './filesApi';
import { FILES_BASE } from './base';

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

function mockFail(status, body = 'bad path') {
  return Promise.resolve({
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body,
  });
}

test('readFile posts session_id + path to the read endpoint', async () => {
  global.fetch.mockReturnValueOnce(mockOk({ path: 'a.py', content: 'x', language: 'python' }));
  const out = await readFile({ sessionId: 's1', path: 'a.py' });
  expect(out.content).toBe('x');
  const [url, opts] = global.fetch.mock.calls[0];
  expect(url).toBe(`${FILES_BASE}/api/session/files/read`);
  expect(JSON.parse(opts.body)).toEqual({ session_id: 's1', path: 'a.py' });
});

test('writeFile sends content in the body', async () => {
  global.fetch.mockReturnValueOnce(mockOk({ path: 'a.py', bytes: 1 }));
  await writeFile({ sessionId: 's1', path: 'a.py', content: 'y' });
  const body = JSON.parse(global.fetch.mock.calls[0][1].body);
  expect(body).toEqual({ session_id: 's1', path: 'a.py', content: 'y' });
});

test('listDir defaults path to empty string', async () => {
  global.fetch.mockReturnValueOnce(mockOk({ path: '', entries: [] }));
  await listDir({ sessionId: 's1' });
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ session_id: 's1', path: '' });
});

test('copyFile hits the copy endpoint', async () => {
  global.fetch.mockReturnValueOnce(mockOk({ src: 'a', dst: 'b', is_dir: false }));
  await copyFile({ sessionId: 's1', src: 'a', dst: 'b' });
  expect(global.fetch.mock.calls[0][0]).toBe(`${FILES_BASE}/api/session/files/copy`);
});

test('a non-2xx response throws with the server reason', async () => {
  global.fetch.mockReturnValueOnce(mockFail(400, 'path escapes the session workspace'));
  await expect(readFile({ sessionId: 's1', path: '../x' }))
    .rejects.toThrow(/400.*escapes/);
});

test('filesHealth swallows network errors into {ok:false}', async () => {
  global.fetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));
  const h = await filesHealth();
  expect(h.ok).toBe(false);
});
