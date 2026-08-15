// Host-OS gate for UI-only engine choices. MLX is Apple Silicon; offering it
// on Linux is a dead end. Detection is centralized so Configure Agents and
// Statistics cannot drift. This does not rewrite saved backends.

let testNav = null;

/** Test-only: inject a navigator-like object, or null to restore. */
export function mockHostNavigator(nav) {
  testNav = nav;
}

function resolveNav(nav) {
  if (nav !== undefined) return nav;
  if (testNav !== null) return testNav;
  return typeof navigator !== 'undefined' ? navigator : undefined;
}

function platformBlob(n) {
  if (!n) return '';
  const uaPlatform = n.userAgentData && n.userAgentData.platform;
  return [uaPlatform, n.platform, n.userAgent].filter(Boolean).join(' ');
}

/** True when the browser reports a Linux desktop host (not Android, not Darwin). */
export function isLinuxHost(nav) {
  const blob = platformBlob(resolveNav(nav));
  if (!blob) return false;
  if (/android/i.test(blob)) return false;
  if (/mac os x|macintosh|iphone|ipad|ipod|macintel|macos/i.test(blob)) return false;
  return /linux/i.test(blob);
}

/** Whether the UI should offer MLX as a selectable engine. */
export function offerMlxInUi(nav) {
  return !isLinuxHost(nav);
}

/**
 * Backends shown in pickers. On Linux, MLX is omitted unless `currentId` is
 * already mlx so a saved agent can keep displaying its existing value.
 */
export function selectableBackends(backends, opts = {}) {
  const { currentId, nav } = opts;
  if (offerMlxInUi(nav)) return backends;
  return backends.filter((b) => b.id !== 'mlx' || b.id === currentId);
}

/** Cache-family cards/filters on Statistics. Linux drops the idle MLX family. */
export function visibleCacheKinds(kinds, nav) {
  if (offerMlxInUi(nav)) return kinds;
  return kinds.filter((k) => k.backend !== 'mlx');
}
