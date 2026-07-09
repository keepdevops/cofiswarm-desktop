import { useEffect, useRef, useState } from 'react';
import { appendSample } from '../layouts/coordinator/metricHistory';

/**
 * Accumulates the per-port /api/pressure readings produced by useKvPoller into a
 * bounded time-series buffer (see metricHistory.appendSample), so the Workspace
 * "Agents" tab can plot a running history without adding a second poller.
 *
 * Composed next to useKvPoller in useCoordinatorState so history keeps filling
 * regardless of which Workspace tab is open. Returns the buffer Map — a fresh
 * reference each accepted tick so consumers re-render.
 */
export function useKvHistory(kvReadings) {
  const bufferRef = useRef(new Map());
  const [buffer, setBuffer] = useState(bufferRef.current);

  useEffect(() => {
    // No readings (offline / not yet fetched) — leave existing history in place
    // rather than churn. It naturally ages out of the window on the next fill.
    if (!Array.isArray(kvReadings) || kvReadings.length === 0) return;
    try {
      const now = Date.now();
      const next = appendSample(bufferRef.current, kvReadings, now);
      bufferRef.current = next;
      setBuffer(next);
    } catch (err) {
      console.error('useKvHistory: failed to append pressure sample:', err);
    }
  }, [kvReadings]);

  return buffer;
}
