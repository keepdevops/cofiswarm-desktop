export function buildStreamCallbacks({
  assembled, scheduleFlush, flushNow, cancelFlush,
  cancelRef, wallStart, runMark,
  setResponses, setAgentErrors, setFinalAnswer,
  setLastMeta, setLoading, setError, setCurrentSession,
  onTes,
  resolve, reject,
}) {
  // Cascade/pipeline stream the synthesizer's combined answer as ordinary
  // `token` events tagged with its agent name, announced by a `synthesis_start`
  // event. Capture that name so onDone can promote its output to `final`
  // (the coordinator never emits a distinct `final` event).
  let synthAgent = null;
  return {
    onSynthesisStart(agent) {
      if (agent) synthAgent = agent;
    },
    // The critic accepted before the last round. Dropped once the user has left the run.
    onGraphStop({ round, rounds }) {
      setLastMeta(prev => (prev?.runMark === runMark ? { ...prev, graphStop: { round, rounds } } : prev));
    },
    // A routed graph's router chose which candidates run (or fell back to all of them).
    onRoute(route) {
      setLastMeta(prev => (prev?.runMark === runMark ? { ...prev, route } : prev));
    },
    onToken(agent, delta) {
      if (assembled[agent]) assembled[agent].push(delta);
      else assembled[agent] = [delta];
      scheduleFlush();
    },
    onAgentDone(agent) {
      flushNow();
      const text = assembled[agent]?.join('') || '';
      if (text) {
        setLastMeta(prev => {
          if (!prev?.stage_outputs?.length) return prev;
          return {
            ...prev,
            stage_outputs: prev.stage_outputs.map((s) => (
              s.agent === agent ? { ...s, output: text } : s
            )),
          };
        });
      }
    },
    onStage(data) {
      if (!data?.agent) return;
      setLastMeta(prev => ({
        ...(prev || {}),
        stage_outputs: [
          ...(prev?.stage_outputs || []),
          {
            step: data.step,
            agent: data.agent,
            output: '',
            // Kept when a stream names both ends of a handoff. Today's stage
            // events only send `agent`; these stay unset and the canvas derives
            // the hop from the drawn edges instead.
            ...(data.from || data.sender || data.source || data.prev
              ? { from: data.from || data.sender || data.source || data.prev }
              : {}),
            ...(data.to || data.receiver ? { to: data.to || data.receiver } : {}),
          },
        ],
      }));
    },
    onMetrics(data) {
      const timings = (data?.timings && typeof data.timings === 'object') ? data.timings : data;
      const wallMs = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() - wallStart : Date.now() - wallStart;
      setLastMeta(prev => ({ ...(prev || {}), timings, wall_ms: wallMs }));
    },
    onRouting(data) {  // MS-161 Phase C: surface streamed backend-routing decisions
      if (data && typeof data === 'object') setLastMeta(prev => ({ ...(prev || {}), routing: data }));
    },
    onRag(data) {  // RAG context meta (top_k/min_score/hits/scoped_sources) for the streamed broadcast
      if (data && typeof data === 'object') setLastMeta(prev => ({ ...(prev || {}), rag: data }));
    },
    onTes(tes) {  // MS-72: stream TES into sparkline history
      onTes?.(tes);
    },
    onSelected({ classifier, agents: picked }) {
      setLastMeta(prev => ({ ...(prev || {}), classifier, selected: picked }));
    },
    onSession({ session_id, run_id }) {
      // Sent after the run was recorded: it is in history, not necessarily on disk.
      if (typeof run_id === 'string' && run_id) runMark.runId = run_id;
      if (session_id) setCurrentSession({ sessionId: session_id, runId: run_id });
    },
    onDone() {
      flushNow();
      setLoading(false);
      cancelRef.current = null;
      const agents = {};
      for (const k of Object.keys(assembled)) agents[k] = assembled[k].join('');
      // Promote the synthesizer's streamed output to the final answer so the
      // session panel shows it and cascade/pipeline don't false-warn "ran
      // without synthesis". null when no synthesizer ran (router/flat).
      const final = synthAgent && agents[synthAgent] ? agents[synthAgent] : null;
      if (final) setFinalAnswer(final);
      resolve({ agents, final, meta: null });
    },
    onError(agent, message) {
      console.error('[useSwarm] stream error:', agent, message);
      if (!agent) {
        cancelFlush();
        setError(message);
        setLoading(false);
        cancelRef.current = null;
        reject(new Error(message));
      } else {
        setAgentErrors(prev => ({ ...prev, [agent]: message }));
      }
    },
  };
}
