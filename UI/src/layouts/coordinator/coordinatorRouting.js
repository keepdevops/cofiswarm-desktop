/**
 * Router graph routing: which candidates run.
 *
 * The Router pattern saves `route: "select"` with its hub node as `router`: the
 * coordinator then runs only the candidates the hub's classifier picks. The
 * "Run all candidates" toggle saves `route: "all"` instead, which is how every
 * graph behaved before routing existed. Other patterns save neither field.
 */

/** The node that sends and never receives (the classifier), by name; null for none. */
function hubName(agents, edges) {
  const received = new Set(edges.map((e) => e.to));
  const hub = edges.map((e) => e.from).find((id) => !received.has(id));
  return agents.find((a) => a.id === hub)?.name ?? null;
}

/** The preset fields for the current pattern: {route, router?} or {}. */
export function routingFields({ pattern, agents = [], edges = [], runAll = false, cyclic = false }) {
  if (pattern !== 'router' || edges.length === 0) return {};
  // select on a loop is refused; omit route and every node runs.
  if (cyclic) return {};
  if (runAll) return { route: 'all' };
  const router = hubName(agents, edges);
  return router ? { route: 'select', router } : {};
}

/** A loaded preset's routing, after the toggle and a loop drawn on top of it. */
function loadedRoute(loaded, { agents = [], edges = [], runAll = false, cyclic = false } = {}) {
  if (!loaded || !loaded.route) return {};
  if (cyclic && loaded.route === 'select') {
    const { route, router, ...rest } = loaded;
    return rest;
  }
  if (runAll && loaded.route === 'select') {
    const { router, ...rest } = loaded;
    return { ...rest, route: 'all' };
  }
  // route "all" stores no router. The hub is read from the canvas, and a loop
  // or a graph with no hub cannot be select, so route is omitted.
  if (!runAll && loaded.route === 'all') {
    const { route, router, ...rest } = loaded;
    if (cyclic) return rest;
    const hub = hubName(agents, edges);
    return hub ? { ...rest, route: 'select', router: hub } : rest;
  }
  return { ...loaded };
}

/**
 * The routing fields to save. A loaded preset keeps the ones it came with (the
 * canvas has no pattern then); otherwise the Router pattern decides.
 */
export function presetRouting({ pattern, agents, edges, runAll, loaded = null, cyclic = false }) {
  return pattern
    ? routingFields({ pattern, agents, edges, runAll, cyclic })
    : loadedRoute(loaded, { agents, edges, runAll, cyclic });
}

/**
 * The body for saving `target`. In-place keeps the loaded preset's base_mode
 * (custom_modes::apply honours it only at first registration). Save As of a
 * loaded preset with no pattern card selected keeps that preset's routing.
 */
export function graphSavePayload({
  target, loadedName, pattern, agents, edges, runAll = false, cyclic = false,
  loadedRouting = null, base, loadedBase = null,
}) {
  const inPlace = !!loadedName && target === loadedName;
  const keepLoaded = !pattern && !!loadedName;
  const payload = {
    ...base,
    ...presetRouting({
      pattern, agents, edges, runAll, cyclic,
      loaded: (keepLoaded || inPlace) ? loadedRouting : null,
    }),
  };
  return (inPlace && loadedBase) ? { ...payload, base_mode: loadedBase } : payload;
}

/** What the live run view shows for a `route` event: greyed nodes and a notice. */
export function routeView(route) {
  if (!route) return { skipped: [], notice: null, fallback: false };
  if (route.fallback) {
    return {
      skipped: [],
      fallback: true,
      notice: `Router ${route.router} fell back to running all candidates: ${route.reason || 'no reason given'}.`,
    };
  }
  return {
    skipped: route.skipped,
    fallback: false,
    notice: `Router ${route.router} selected ${route.selected.join(', ')}.`,
  };
}
