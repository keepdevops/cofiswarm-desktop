import { PATTERN_TO_MODE } from './coordinatorData';
import { PYTHON_ORCHESTRATE_MODES } from '../../utils/modeManifest';

/**
 * What Launch will make the coordinator run, decided in one place so the
 * Configure label and the Launch handler cannot disagree.
 *
 * Built-in modes never carry edges (the coordinator refuses them). A canvas
 * with edges therefore runs as a GRAPH MODE: the loaded named graph, or the
 * scratch `graph-<pattern>` mode an unsaved canvas is saved as on Launch.
 * See docs/superpowers/specs/2026-10-15-graph-mode-separation-design.md.
 */
export const BUILTIN_MODES = new Set(['flat', 'pipeline', 'cascade', 'router']);
const PATTERN_PREFIX = 'pattern:';

export function autoGraphName(pattern) {
  return `graph-${pattern || 'custom'}`;
}

// Names the coordinator never promotes to a mode (custom_modes::apply skips them),
// so a graph saved under one would launch as plain base mode with its edges dropped.
export function isReservedGraphName(name) {
  return BUILTIN_MODES.has(name) || PYTHON_ORCHESTRATE_MODES.has(name)
    || String(name).startsWith(PATTERN_PREFIX);
}

export function launchTarget({
  namedGraph = null, pattern = null, edgeCount = 0, loadedBase = null,
} = {}) {
  const baseMode = PATTERN_TO_MODE[pattern] || loadedBase || 'cascade';
  // A legacy preset saved under a reserved name is never promoted to a mode.
  if (namedGraph && !isReservedGraphName(namedGraph)) return { mode: namedGraph, kind: 'graph', baseMode, autoGraph: false };
  if (edgeCount > 0) {
    return { mode: autoGraphName(pattern), kind: 'graph', baseMode, autoGraph: true };
  }
  return { mode: baseMode, kind: 'builtin', baseMode, autoGraph: false };
}

export function describeLaunchTarget(target) {
  return target.kind === 'graph'
    ? `graph mode ${target.mode} (${target.baseMode} base)`
    : target.mode;
}

/** Save As of a name that is not already loaded and not already in the picker. */
export function isNewNamedGraph(name, { loadedName = null, presets = [] } = {}) {
  if (!name || name === loadedName) return false;
  return !presets.some((g) => g && g.name === name);
}
