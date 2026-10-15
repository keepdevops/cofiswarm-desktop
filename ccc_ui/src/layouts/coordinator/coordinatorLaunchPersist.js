import { launchTarget, describeLaunchTarget } from './coordinatorLaunchTarget';

/**
 * After a successful deploy, make the coordinator run what the canvas shows.
 *
 * Built-in modes never receive edges (the coordinator refuses them). A canvas
 * with edges is saved as a GRAPH MODE — the loaded named graph, or the scratch
 * `graph-<pattern>` — and activated; an edge-less canvas activates its built-in
 * mode. The per-pattern autosave keeps the canvas restorable after a reload.
 *
 * Returns a message for the launch-error banner, or null. The engines are
 * already up when this runs, so a failure here must not fail the launch — but
 * it must be visible: the coordinator would otherwise stay on its previous
 * mode while the label claims otherwise.
 */
export async function persistLaunchGraph({
  deployed, pattern, agents, edges, rounds, graphHasCycle, graphPresets, payloadFor, onModeChange,
}) {
  // Gate on the deploy that just happened, not the `online` prop captured when
  // Launch was clicked (stale after Shutdown -> Launch or a cold launch).
  if (!deployed) return null;
  const target = launchTarget({
    namedGraph: graphPresets.loadedName, pattern,
    edgeCount: edges.length, loadedBase: graphPresets.loadedBase,
  });
  const label = describeLaunchTarget(target);

  if (pattern && !graphPresets.loadedName) {
    await graphPresets.autosave(
      pattern, graphPresets.payload(pattern, agents, edges, rounds, graphHasCycle));
  }

  if (target.kind === 'graph') {
    // The scratch graph-<pattern> is overwritten per launch, never "loaded".
    const saved = target.autoGraph
      ? await graphPresets.saveAs(target.mode, payloadFor(target.mode), { load: false, force: true })
      : await graphPresets.saveAs(target.mode, payloadFor(target.mode), { force: true });
    if (!saved) {
      console.error(`persistLaunchGraph: saving ${label} failed`);
      return `Swarm launched, but ${label} could not be saved — the coordinator `
        + 'did not switch to it. See the console for details.';
    }
  }

  const switched = await onModeChange?.(target.mode);
  if (switched === false) {
    console.error(`persistLaunchGraph: switching to ${label} failed`);
    return `Swarm launched, but switching to ${label} failed — the coordinator `
      + 'did not switch to it. See the console for details.';
  }
  return null;
}
