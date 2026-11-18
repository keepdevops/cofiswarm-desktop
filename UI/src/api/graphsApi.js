import { send } from './httpClient';

// Named execution-graph presets. Unlike modesApi (gated to the 4 registered
// modes), these are keyed by an arbitrary name — a pattern id for per-pattern
// auto-restore, or a user-chosen name for "Save As" — so every wizard pattern
// round-trips. Preset shape: { name, base_mode, nodes:[...], edges:[...], rounds }.

/** @returns {Promise<import('./apiTypes').GraphPreset[]>} */
export async function fetchGraphPresets() {
  const response = await send(`/graphs`);
  if (!response.ok) throw new Error(`Failed to list graphs: ${response.status}`);
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

/** Fetch one preset, or null when it doesn't exist (404). Other errors throw. */
/** @returns {Promise<import('./apiTypes').GraphPreset|null>} */
export async function fetchGraphPreset(name) {
  const response = await send(`/graphs/${encodeURIComponent(name)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to fetch graph: ${response.status}`);
  return response.json();
}

/**
 * Save (upsert) a preset. `graph` is { base_mode?, nodes, edges, rounds? }.
 * Nodes/edges are stored verbatim (not filtered against the live roster) so a
 * saved graph can reference agents that aren't spawned yet.
 */
export async function saveGraphPreset(name, graph) {
  const response = await send(`/graphs/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(graph || {}),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to save graph: ${response.status}`);
  }
  return response.json();
}

export async function deleteGraphPreset(name) {
  const response = await send(`/graphs/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  });
  if (!response.ok && response.status !== 404) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to delete graph: ${response.status}`);
  }
  return response.json().catch(() => ({}));
}
