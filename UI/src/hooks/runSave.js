import { useSyncExternalStore } from 'react';

// How a run's history save failed, by the run's record (useSwarmSubmit's runMark):
// 'failed', or 'unknown' when its answer was lost. The save can answer after its reply
// is in the transcript and the next run has begun, so this is kept apart from lastMeta.
const failed = new WeakMap();
const listeners = new Set();

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** @param {object} run @param {'failed' | 'unknown'} status */
export function noteRunNotSaved(run, status) {
  failed.set(run, status);
  listeners.forEach((listener) => listener());
}

/** 'failed', 'unknown', or null for a run with no failed save. */
export function useRunNotSaved(run) {
  return useSyncExternalStore(subscribe, () => (run && failed.get(run)) || null);
}
