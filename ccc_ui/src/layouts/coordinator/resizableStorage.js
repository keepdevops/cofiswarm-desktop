export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A stored pixel size. A missing or unreadable value returns the fallback. */
export function readStoredNumber(key, fallback, label) {
  try {
    const v = parseInt(localStorage.getItem(key), 10);
    return Number.isFinite(v) ? v : fallback;
  } catch (err) {
    console.error(`${label}: localStorage read failed:`, err);
    return fallback;
  }
}

/** Persist a pixel size. Graph height rounds; the column width does not. */
export function writeStoredNumber(key, value, label, { round = false } = {}) {
  try {
    const n = round ? Math.round(value) : value;
    localStorage.setItem(key, String(n));
  } catch (err) {
    console.error(`${label}: localStorage write failed:`, err);
  }
}
