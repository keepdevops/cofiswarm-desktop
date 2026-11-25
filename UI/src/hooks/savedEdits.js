// Reply edits the server confirmed, announced to whoever holds the history. Not a prop
// of the Workspace: an edit can be confirmed after the Workspace is gone.
const listeners = new Set();

/** Calls `listener(runId, text)` for each confirmed edit; returns the unsubscribe. */
export function onSavedEdit(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishSavedEdit(runId, text) {
  listeners.forEach((listener) => listener(runId, text));
}
