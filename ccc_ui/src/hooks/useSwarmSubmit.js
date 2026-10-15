import { useCallback } from 'react';
import { submitPromptStream, submitPromptStreamMlx } from '../api/swarmApi';
import { createRafResponseAccumulator, runOrchestrateStream } from './useOrchestrateStream';
import { buildStreamCallbacks } from './useSwarmSubmit.stream';

export function useSwarmSubmit({
  currentSession, backend, cancelRef,
  setLoading, setError, setResponses,
  setFinalAnswer, setLastMeta, setCurrentSession,
}) {
  const submit = useCallback((prompt, temperature = 0.7, opts = {}) => {
    if (cancelRef.current) { cancelRef.current(); cancelRef.current = null; }

    setLoading(true);
    setError(null);
    setResponses({});
    setFinalAnswer(null);
    setLastMeta(null);

    const wallStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    if (opts.orchestrateMode) {
      return runOrchestrateStream({
        prompt,
        orchestrateMode: opts.orchestrateMode,
        orchestrateParams: opts.orchestrateParams,
        ragOpts: { useRag: opts.useRag, ragTopK: opts.ragTopK, ragMinScore: opts.ragMinScore, ragSources: opts.ragSources, saveToRag: opts.saveToRag },
        wallStart,
        cancelRef,
        setResponses, setFinalAnswer, setLastMeta, setLoading, setError,
      });
    }

    const requestOpts = { ...opts };
    if (opts.followup && !requestOpts.sessionId && currentSession?.sessionId)
      requestOpts.sessionId = currentSession.sessionId;
    if (opts.followup && !requestOpts.parentRunId && currentSession?.runId)
      requestOpts.parentRunId = currentSession.runId;

    const { assembled, scheduleFlush, flushNow, cancelFlush } =
      createRafResponseAccumulator(setResponses);

    const streamFn = backend === 'mlx' ? submitPromptStreamMlx : submitPromptStream;

    return new Promise((resolve, reject) => {
      cancelRef.current = streamFn(prompt, temperature, requestOpts,
        buildStreamCallbacks({
          assembled, scheduleFlush, flushNow, cancelFlush,
          cancelRef, wallStart,
          setFinalAnswer,
          setLastMeta, setLoading, setError, setCurrentSession,
          resolve, reject,
        }),
      );
    });
  }, [currentSession, backend, cancelRef,
      setLoading, setError, setResponses,
      setFinalAnswer, setLastMeta, setCurrentSession]);

  return { submit };
}
