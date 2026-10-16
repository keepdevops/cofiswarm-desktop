// Last host-memory TOTAL read from the proxy (/api/memory), kept in this
// browser so the UI can budget against this machine's real size while the
// proxy is down (stack stopped or restarting) instead of the 12 GB fallback
// tier in SwarmConfig.risk.js. A browser cannot read system memory itself, so
// the last measurement is the best figure available.
//
// Total only: used/free go stale the moment they are read, so a cached
// reading never claims live usage — consumers that need used_gb/free_gb see
// them absent and fall back to their estimates, as they do today.

const KEY = 'cf-host-memory-total';

export function rememberHostMemory(reading) {
  if (!reading?.ok || !Number.isFinite(reading.total_gb) || reading.total_gb <= 0) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ total_gb: reading.total_gb, measured_at: Date.now() }));
  } catch (err) {
    console.error('hostMemoryCache: localStorage write failed:', err);
  }
}

/** The last measured total as a hostMemory-shaped reading, or null if none. */
export function lastKnownHostMemory() {
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch (err) {
    console.error('hostMemoryCache: localStorage read failed:', err);
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!Number.isFinite(v?.total_gb) || v.total_gb <= 0) {
      console.error('hostMemoryCache: ignoring invalid cached reading:', raw);
      return null;
    }
    return { ok: true, total_gb: v.total_gb, source: 'cache', stale: true, measured_at: v.measured_at ?? null };
  } catch (err) {
    console.error('hostMemoryCache: ignoring unparseable cached reading:', err);
    return null;
  }
}
