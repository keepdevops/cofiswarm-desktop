import { useEffect, useRef } from 'react';

const META_KEYS = new Set(['prompt', 'temperature', 'timestamp', '_final', '_mode', '_session_id', '_run_id']);

export function greeting(session, patternName, count) {
  return {
    id: `greet-${session}`,
    from: 'coordinator',
    text: `Hello! I'm running the ${patternName} architecture. ${count} specialized agents are ready.`,
  };
}

export function entryToReply(entry) {
  if (entry._final) return entry._final;
  const names = Object.keys(entry).filter((k) => !META_KEYS.has(k) && entry[k]);
  if (names.length === 0) return '';
  if (names.length === 1) return entry[names[0]];
  return names.map((n) => `**${n}**\n${entry[n]}`).join('\n\n');
}

/**
 * After the first paint, reset the transcript once when the active mode becomes
 * the named graph just created. A later switch to some other graph does not
 * reset — that graph was not the one this session created.
 */
export function useCreatedGraphReset(createdGraph, activeMode, resetRef) {
  const skipMount = useRef(true);
  const seen = useRef(null);
  useEffect(() => {
    if (skipMount.current) {
      skipMount.current = false;
      return;
    }
    if (!createdGraph || activeMode !== createdGraph || seen.current === createdGraph) return;
    seen.current = createdGraph;
    resetRef.current();
  }, [createdGraph, activeMode, resetRef]);
}
