import { checkHealth, HEALTH_TIMEOUT_MS } from './configApi.health';

// fetch that only settles when its signal aborts, like a proxy that accepted
// the connection and never answered.
function hangingFetch() {
  return jest.fn((url, { signal } = {}) => new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  }));
}

describe('checkHealth', () => {
  let errorSpy;
  beforeEach(() => { errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => {
    jest.useRealTimers();
    errorSpy.mockRestore();
    delete global.fetch;
  });

  it('returns true when /health answers ok', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
    await expect(checkHealth()).resolves.toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('returns false and logs when /health never answers', async () => {
    jest.useFakeTimers();
    global.fetch = hangingFetch();
    const pending = checkHealth();
    jest.advanceTimersByTime(HEALTH_TIMEOUT_MS);
    await expect(pending).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      '[configApi] health check failed:', `no answer within ${HEALTH_TIMEOUT_MS} ms`);
  });

  it('returns false and logs when the connection is refused', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(checkHealth()).resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
