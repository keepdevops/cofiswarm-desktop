import { submitOrchestrateStream, saveOrchestrateHistory } from '../api/client';
import { createRunGuard } from './runGuard';
import { noteRunNotSaved } from './runSave';

/** RAF-throttled per-agent token accumulator for SSE streams. */
export function createRafResponseAccumulator(setResponses) {
  const assembled = {};
  let rafId = null;

  const flushResponses = () => {
    const snapshot = {};
    for (const k of Object.keys(assembled)) snapshot[k] = assembled[k].join('');
    setResponses(snapshot);
    rafId = null;
  };
  const scheduleFlush = () => {
    if (!rafId) rafId = requestAnimationFrame(flushResponses);
  };
  const cancelFlush = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  };
  const flushNow = () => {
    cancelFlush();
    flushResponses();
  };

  return { assembled, scheduleFlush, flushNow, cancelFlush };
}

/**
 * Python-mode orchestrate SSE path — assembles per-agent tokens, sets final
 * answer/meta, persists history. Returns a Promise resolved on stream done.
 */
export function runOrchestrateStream({
  prompt,
  orchestrateMode,
  orchestrateParams = {},
  ragOpts = {},
  wallStart,
  cancelRef,
  setResponses,
  setAgentErrors,
  setFinalAnswer,
  setLastMeta,
  setLoading,
  setError,
  onTes,
}) {
  const { assembled, scheduleFlush, flushNow, cancelFlush } =
    createRafResponseAccumulator(setResponses);
  const agentFailures = [];
  const run = createRunGuard();
  // The run's record (see useSwarmSubmit): no run id until its save answers with one.
  const runMark = { runId: null };
  setLastMeta({ runMark });

  return new Promise((resolve, reject) => {
    const abort = submitOrchestrateStream(
      orchestrateMode,
      prompt,
      orchestrateParams,
      ragOpts,
      run.guard({
        onToken(agentId, text) {
          if (assembled[agentId]) assembled[agentId].push(text);
          else assembled[agentId] = [text];
          scheduleFlush();
        },
        onAgentStart(agentId, eventMeta) {
          setLastMeta(prev => ({ ...(prev || {}), _phase: { agent: agentId, ...eventMeta } }));
        },
        onAgentDone() {
          flushNow();
        },
        onDone(data) {
          flushNow();
          if (typeof data?.meta?.tes === 'number') onTes?.(data.meta.tes);
          // No final answer, and an agent said why: that reason is the outcome. Any
          // tokens so far are only the steps that ran before it failed.
          if (!data?.result && agentFailures.length) setError(agentFailures.join('\n'));
          const resultText = data?.result
            || Object.values(assembled).map(a => a.join('')).join('');
          // An answer built without every agent says so, or it reads as complete.
          const shown = data?.result && agentFailures.length
            ? `${resultText}\n\n⚠ ${agentFailures.join('\n⚠ ')}` : resultText;
          setFinalAnswer(shown || null);
          const ragChunks = data?.meta?.rag_chunks;
          let ragMeta = null;
          if (Array.isArray(ragChunks) && ragChunks.length > 0) {
            ragMeta = {
              requested: true, used: true, top_k: ragChunks.length,
              hits: ragChunks.map((c, i) => ({
                source_path: c.source_path, chunk_idx: i,
                distance: c.distance, content: c.content,
              })),
            };
          } else if (ragOpts.useRag) {
            // Asked for and not used; rag_reason says why, when it was not a plain miss.
            ragMeta = { requested: true, used: false, hits: [], reason: data?.meta?.rag_reason };
          } else if (ragOpts.useLessons) {
            ragMeta = { requested: false, used: false, hits: [] };
          }
          if (ragMeta && ragOpts.useLessons) {
            const lessons = data?.meta?.lessons;
            ragMeta.lessons = Array.isArray(lessons) ? lessons : [];
            if (typeof data?.meta?.lessons_reason === 'string') ragMeta.lessons_reason = data.meta.lessons_reason;
          }
          setLastMeta({
            mode: orchestrateMode, ...(data?.meta || {}), runMark,
            wall_ms: Date.now() - wallStart,
            ...(ragMeta ? { rag: ragMeta } : {}),
          });
          setLoading(false);
          cancelRef.current = null;
          const lessonIds = (ragMeta?.lessons || []).filter((id) => typeof id === 'string' && id);
          saveOrchestrateHistory({
            prompt,
            result: resultText || '',
            mode: orchestrateMode,
            sessionId: data?.session_id || '',
            saveToRag: ragOpts.saveToRag,
            // History "_meta.lessons", as the coordinator's own routes record it. Only
            // well-formed ids: the coordinator refuses the whole save for a bad one.
            ...(lessonIds.length ? { lessons: lessonIds } : {}),
          }).then(({ runId, sessionId, status }) => {
            runMark.runId = runId;
            // On this run only, never the current session: the next prompt does not follow it.
            runMark.sessionId = sessionId;
            if (status !== 'saved') noteRunNotSaved(runMark, status);
          })
            .catch((err) => {
              console.error('[useOrchestrateStream] history save failed:', err);
              noteRunNotSaved(runMark, 'unknown');
            })
            // After the save, so the caller's history reload includes this run.
            .finally(() => resolve({ final: resultText, meta: data?.meta }));
        },
        onError(agentId, message) {
          console.error('[useOrchestrateStream] error:', agentId, message);
          if (!agentId) {
            cancelFlush();
            setError(message);
            setLoading(false);
            cancelRef.current = null;
            reject(new Error(message));
          } else {
            agentFailures.push(message);
            setAgentErrors(prev => ({ ...prev, [agentId]: message }));
          }
        },
      }),
    );
    // Stopped or superseded: show what had arrived and settle (see useSwarmSubmit).
    cancelRef.current = () => { run.end(); abort(); flushNow(); resolve(null); };
  });
}
