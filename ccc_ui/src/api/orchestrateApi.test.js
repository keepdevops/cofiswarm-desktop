/**
 * Orchestrate URLs. API_BASE already ends in /api, so these paths must not
 * add a second /api segment.
 */
import { API_BASE } from './base';

describe('orchestrate URLs', () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: 'ok' }),
      body: null,
    });
  });

  test('submitOrchestrate posts to /api/orchestrate', async () => {
    const { submitOrchestrate } = require('./orchestrateApi');
    await submitOrchestrate('flat', 'hello');
    expect(fetch).toHaveBeenCalledWith(
      `${API_BASE}/orchestrate`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetch.mock.calls[0][0]).not.toContain('/api/api/');
  });

  test('saveOrchestrateHistory posts to /api/history/entry', async () => {
    const { saveOrchestrateHistory } = require('./orchestrateApi');
    await saveOrchestrateHistory({ prompt: 'p', result: 'r', mode: 'flat', sessionId: 's' });
    expect(fetch.mock.calls[0][0]).toBe(`${API_BASE}/history/entry`);
  });

  test('stream posts to /api/orchestrate/stream', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { submitOrchestrateStream } = require('./orchestrateApi.stream');
    submitOrchestrateStream('flat', 'hello', {}, {}, {});
    await Promise.resolve();
    await Promise.resolve();
    expect(fetch.mock.calls[0][0]).toBe(`${API_BASE}/orchestrate/stream`);
    expect(fetch.mock.calls[0][0]).not.toContain('/api/api/');
    spy.mockRestore();
  });
});
