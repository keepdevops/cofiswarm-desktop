/**
 * Every DOM handle the capture script touches, in one place.
 *
 * These mirror the real coordinator wizard (ccc_ui/src/layouts/coordinator/).
 * When a component's markup changes, fix it HERE — capture/actions.mjs never
 * hardcodes a selector. `assertSelectors()` fails loudly at startup so a
 * renamed class surfaces as a clear error instead of a silent 40s timeout
 * mid-recording.
 */

export const S = {
  // Shell
  header: '.cf-header',
  wordmark: '.cf-wordmark__name',
  screen: '.cf-screen',

  // Step 1 — PatternPicker
  patternScreen: '.cf-patterns',
  patternGrid: '.cf-pattern-grid',
  patternCard: '.cf-pattern-card',
  patternCardActive: '.cf-pattern-card--active',
  patternCardName: '.cf-pattern-card__name',
  heroTitle: '.cf-hero__title',
  toConfigure: 'button.cf-btn--primary',

  // Step 2 — ConfigureAgents
  configureScreen: '.cf-configure',
  configureTitle: '.cf-configure__title',
  roster: '.cf-roster',
  rosterItem: '.cf-roster__item',
  rosterName: '.cf-roster__name',
  graph: '.cf-graph',
  graphNode: '.cf-node',
  graphEdge: '.cf-edge',
  // The ONLY place the DOM exposes an edge's endpoints: aria-label reads
  // "Delete edge from <A> to <B>" (AgentGraph.js). See capture/graph.mjs.
  edgeDel: '.cf-edge__del',
  addEdgeBtn: '.cf-graph__tools button',   // filtered by text: "Add Edge"
  presets: '.cf-graph__presets',
  presetLoad: '.cf-graph__load',
  risk: '.cf-risk',
  riskBadge: '.cf-risk__badge',
  autotuneBtn: '.cf-risk__actions .cf-btn--light',
  toWorkspace: '.cf-configure__top .cf-btn--light',

  // Step 3 — Workspace
  workspaceScreen: '.cf-workspace',
  workspaceTitle: '.cf-workspace__title',
  // ALWAYS present: it is the badge element, which gains --off when offline. Test
  // for liveBadgeOnline, never for liveBadge, when asking "is the swarm up?".
  liveBadge: '.cf-live',
  liveBadgeOff: '.cf-live--off',
  liveBadgeOnline: '.cf-live:not(.cf-live--off)',
  launchBtn: '.cf-workspace__top .cf-btn--light',
  shutdownBtn: '.cf-btn--danger',
  deployProgress: '.cf-progress',
  tabs: '.cf-tabs',
  tab: '.cf-tab',
  tabActive: '.cf-tab--active',
  sessionBody: '.cf-session__body',
  composer: '.cf-composer',
  composerInput: '.cf-composer__input',
  sendBtn: '.cf-send',
  message: '.cf-msg',
  // The streaming bubble and the committed reply render identical markup, so the
  // NEWEST match is the answer either way — see capture/stream.mjs.
  msgCoordinator: '.cf-msg--coordinator',
  msgBubble: '.cf-msg__bubble',
  typing: '.cf-typing',

  // Global toast stack (components/ToastManager.js), mounted by ToastProvider in
  // index.js — the deploy handshake surfaces here, not in the coordinator layout.
  toast: '.toast',

  // Live Statistics tab — WorkspaceAgents
  cacheSummary: '.cf-cachesum',
  agentRow: '.cf-agentrow',
  chartToggle: '.cf-chart-toggle',
  chartWrap: '.cf-chart-wrap',
};

// Selectors that must exist on the very first screen. Anything later is
// asserted by the action that needs it (a missing Workspace node on step 1 is
// expected, not an error).
const BOOT_REQUIRED = [S.header, S.patternScreen, S.patternGrid, S.patternCard, S.toConfigure];

/**
 * Fail loudly at boot if the UI no longer matches selectors.mjs. Returns the
 * list of confirmed selectors; throws with every missing one named.
 */
export async function assertSelectors(page, log = console.log) {
  const missing = [];
  for (const sel of BOOT_REQUIRED) {
    const n = await page.locator(sel).count();
    if (n === 0) missing.push(sel);
  }
  if (missing.length > 0) {
    throw new Error(
      `capture: UI does not match selectors.mjs — missing ${missing.join(', ')}. ` +
      'The coordinator layout markup probably changed; update hero-video/capture/selectors.mjs.');
  }
  log(`✓ selectors verified (${BOOT_REQUIRED.length} boot handles present)`);
  return BOOT_REQUIRED;
}

/** Locate a button inside `scope` by its visible text. Buttons in the graph
 *  toolbar carry emoji + label and no test ids, so text is the stable handle. */
export function buttonByText(page, scope, text) {
  return page.locator(`${scope} button`).filter({ hasText: text }).first();
}
