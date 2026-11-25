// Which history entry a live reply's run is, so edits and votes reach that run.

/**
 * The run id for an unlinked live reply, or null while it is not known.
 *
 * `msg.run` is the run's record (useSwarmSubmit): `runId` is the id the server gave,
 * null when the run was not saved or its save has not answered, and undefined when
 * the stream never says. Only the last falls back to the prompt, and then to the
 * newest unclaimed, unstopped entry saved since the prompt was sent and before the
 * same prompt was sent again, however that send ended. Entries are stamped when the
 * run is saved, and user messages when they are sent.
 */
function runIdFor(msg, list, history, claimed) {
  const id = msg.run?.runId;
  if (id !== undefined) {
    return id !== null && history.some((e) => e?._run_id === id) ? id : null;
  }
  const entry = history.findLast((e) => e?._run_id && e.prompt === msg.livePrompt && !e._stopped
    && !claimed.has(e._run_id) && msg.sentAt === list.findLast(
      (sent) => sent.from === 'user' && sent.text === e.prompt && sent.sentAt <= Number(e.timestamp))?.sentAt);
  return entry ? entry._run_id : null;
}

/** The transcript with run ids given to live replies; the same list when none changed. */
export function linkRuns(list, history) {
  const isLoose = (msg) => msg.livePrompt !== undefined && !msg.runId;
  if (!list.some(isLoose)) return list;
  // Ids the server gave: a reply that only guessed one of them loses it, and its vote.
  const owned = new Set(list.map((msg) => msg.run?.runId).filter(Boolean));
  const isWrongGuess = (msg) => msg.livePrompt !== undefined && owned.has(msg.runId)
    && msg.run?.runId !== msg.runId;
  const claimed = new Set([...owned, ...list.map((msg) => msg.runId).filter(Boolean)]);
  let changed = false;
  const next = list.map((msg) => {
    if (isWrongGuess(msg)) {
      changed = true;
      return { ...msg, runId: undefined, outcome: undefined };
    }
    if (!isLoose(msg)) return msg;
    const runId = runIdFor(msg, list, history, claimed);
    if (!runId) return msg;
    claimed.add(runId);
    changed = true;
    return { ...msg, runId };
  });
  return changed ? next : list;
}
