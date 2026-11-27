import { useCallback } from 'react';
import { submitPromptStream, submitPromptStreamMlx } from '../api/client';
import { createRafResponseAccumulator, runOrchestrateStream } from './useOrchestrateStream';
import { buildStreamCallbacks } from './useSwarmSubmit.stream';
import { createRunGuard } from './runGuard';

export function useSwarmSubmit({
  currentSession, backend, cancelRef,
  setLoading, setError, setResponses, setAgentErrors,
  setFinalAnswer, setLastMeta, setCurrentSession,
  onTes,
}) {
  const submit = useCallback((prompt, temperature = 0.7, opts = {}) => {
    if (cancelRef.current) { cancelRef.current(); cancelRef.current = null; }

    setLoading(true);
    setError(null);
    setResponses({});
    setAgentErrors({});
    setFinalAnswer(null);
    setLastMeta(null);

    const wallStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    if (opts.orchestrateMode) {
      return runOrchestrateStream({
        prompt,
        orchestrateMode: opts.orchestrateMode,
        orchestrateParams: opts.orchestrateParams,
        ragOpts: { useRag: opts.useRag, useLessons: opts.useLessons, ragTopK: opts.ragTopK, ragMinScore: opts.ragMinScore, ragSources: opts.ragSources, saveToRag: opts.saveToRag },
        wallStart,
        cancelRef,
        setResponses, setAgentErrors, setFinalAnswer, setLastMeta, setLoading, setError,
      });
    }

    const requestOpts = { ...opts };
    if (opts.followup && !requestOpts.sessionId && currentSession?.sessionId)
      requestOpts.sessionId = currentSession.sessionId;
    if (opts.followup && !requestOpts.parentRunId && currentSession?.runId)
      requestOpts.parentRunId = currentSession.runId;

    // Marks lastMeta as this run's. Leaving the run (New Prompt, another session)
    // clears lastMeta and the mark with it. It is also the run's record: the stream
    // fills in runId, and a reply committed from this run keeps the record, so an id
    // that comes late still reaches its own reply (replyRunLink.js).
    const runMark = { runId: undefined };
    setLastMeta({ runMark });

    const { assembled, scheduleFlush, flushNow, cancelFlush } =
      createRafResponseAccumulator(setResponses);
    const run = createRunGuard();

    const streamFn = backend === 'mlx' ? submitPromptStreamMlx : submitPromptStream;

    return new Promise((resolve, reject) => {
      const abort = streamFn(prompt, temperature, requestOpts,
        run.guard(buildStreamCallbacks({
          assembled, scheduleFlush, flushNow, cancelFlush,
          cancelRef, wallStart, runMark,
          setResponses, setAgentErrors, setFinalAnswer,
          setLastMeta, setLoading, setError, setCurrentSession,
          onTes,
          resolve, reject,
        })),
      );
      // A stopped or superseded run settles with what had arrived, so the caller
      // moves on instead of waiting on a stream that will never finish.
      cancelRef.current = () => { run.end(); abort(); flushNow(); resolve(null); };
    });
  }, [currentSession, backend, cancelRef,
      setLoading, setError, setResponses, setAgentErrors,
      setFinalAnswer, setLastMeta, setCurrentSession, onTes]);

  return { submit };
}
