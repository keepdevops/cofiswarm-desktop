// A stopped run settles at once, but the coordinator saves it a moment later, as
// its engines wind down. Reload History a few times until that run is there.
export const STOPPED_RUN_RELOAD_DELAYS_MS = [1000, 3000, 7000];

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Reload History after each delay until it holds a run for `prompt` saved at or
 * after `since` (ms epoch). Resolves true when found, false after the last try.
 */
export async function reloadHistoryUntil(loadHistory, { prompt, since },
  delays = STOPPED_RUN_RELOAD_DELAYS_MS, sleep = wait) {
  for (const ms of delays) {
    await sleep(ms);
    const data = await loadHistory();
    const saved = Array.isArray(data) && data.some(
      (e) => e?.prompt === prompt && Number(e?.timestamp) >= since);
    if (saved) return true;
  }
  console.warn(`reloadHistoryUntil: the stopped run for "${prompt.slice(0, 40)}" `
    + 'is not in History yet; it will appear on the next reload.');
  return false;
}
