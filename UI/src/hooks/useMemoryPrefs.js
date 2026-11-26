import { useCallback, useMemo, useRef, useState } from 'react';

const STORAGE_KEY = 'cofiswarm-memory';
const DEFAULTS = { save: true, recall: false, lessons: false };
const RECALL_TOP_K = 3;
// Maximum cosine distance of a recalled answer, measured with the Mac bge-base embedder.
const RECALL_MAX_DISTANCE = 0.4;

function readPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULTS;
    const stored = JSON.parse(raw);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('not an object');
    const prefs = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof stored[key] === 'boolean') prefs[key] = stored[key];
      else if (stored[key] !== undefined) console.error(`[useMemoryPrefs] stored "${key}" is not a boolean, using the default`);
    }
    return prefs;
  } catch (err) {
    console.error('[useMemoryPrefs] read failed, using the defaults:', err);
    return DEFAULTS;
  }
}

/** Whether answers are saved to and recalled from RAG, and lessons from earlier
 *  accepted runs are used, remembered in this browser. */
export function useMemoryPrefs() {
  const [prefs, setPrefs] = useState(readPrefs);
  const [unsaved, setUnsaved] = useState(false);
  const latest = useRef(prefs); // so two changes in one batch both stick

  const setPref = useCallback((key, value) => {
    if (!Object.hasOwn(DEFAULTS, key) || typeof value !== 'boolean') {
      console.error(`[useMemoryPrefs] refused ${String(key)}=${String(value)}`);
      return;
    }
    latest.current = { ...latest.current, [key]: value };
    setPrefs(latest.current);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(latest.current));
      setUnsaved(false);
    } catch (err) {
      console.error('[useMemoryPrefs] write failed:', err);
      setUnsaved(true);
    }
  }, []);

  const submitOpts = useMemo(
    () => ({
      saveToRag: prefs.save, useRag: prefs.recall,
      ragTopK: RECALL_TOP_K, ragMinScore: RECALL_MAX_DISTANCE,
      ...(prefs.lessons ? { useLessons: true } : {}), // sent only when on
    }), [prefs]);

  return { prefs, setPref, submitOpts, unsaved };
}
