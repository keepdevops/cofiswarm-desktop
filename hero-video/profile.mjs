/**
 * herocap profile: the CofiSwarm coordinator.
 *
 * Everything herocap cannot know about this app lives here — the beats, the DOM
 * handles, the readiness checks, the design tokens, and the four actions that
 * need real app knowledge (deploy handshake, prompt, streamed answer, drawing a
 * graph edge). The engine in ../../herocap/ knows none of it.
 *
 *   herocap capture --profile .        (from hero-video/)
 *   herocap doctor  --profile .        validate without recording
 */

import { S, assertSelectors } from './capture/selectors.mjs';
import { actions } from './capture/actions.mjs';

/** Refuse to record against a dead stack — a blank video is worse than an error. */
async function preflight({ url, log }) {
  const probe = async (u) => {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(4000) });
      return { ok: r.ok, status: r.status, body: await r.text().catch(() => '') };
    } catch (err) {
      return { ok: false, status: 0, body: err.message };
    }
  };

  const ui = await probe(url);
  if (!ui.ok) {
    throw new Error(
      `UI not reachable at ${url} (${ui.status || 'no response'}). ` +
      'Start the dev server (npm start) or point --url at the built app.');
  }
  log(`✓ UI reachable at ${url}`);

  const agents = await probe('http://localhost:3002/api/agents');
  if (!agents.ok || /Coordinator offline/i.test(agents.body)) {
    log('');
    log('  ⚠ COORDINATOR OFFLINE — /api/agents says the swarm is not deployed.');
    log('    The video would film an empty roster, no risk advisor and no tok/s.');
    log('    Bring the stack up first:  ./ccc_scripts/brewctl up  → then Launch in the UI.');
    log('    Recording anyway (set HERO_REQUIRE_LIVE=1 to make this fatal).');
    log('');
    if (process.env.HERO_REQUIRE_LIVE === '1') {
      throw new Error('coordinator offline and HERO_REQUIRE_LIVE=1');
    }
  } else {
    log('✓ coordinator live on :3002');
  }
}

export default {
  name: 'cofiswarm',
  beats: './capture/beats.json',

  // How a person brings this app up. herocap cannot do it — a two-phase startup
  // like this is app knowledge — so it shows these steps in `doctor`, the wizard
  // and the web UI instead of pretending Capture is enough.
  startup: [
    'cd ~/cofiswarmdev && ./ccc_scripts/brewctl up',
    'open http://localhost:3000/?layout=coordinator',
    'press "Launch Agent Swarm" — brewctl up spawns NO llama-servers by itself',
    'wait for both toasts: "Swarm launching…" then "Swarm online"',
    'verify: curl -s localhost:3002/api/agents  (must not say "Coordinator offline")',
  ],
  // Parsed for the overlay palette so captions never drift off-brand.
  themeTokens: '../ccc_ui/src/styles/tokens.css',
  // The wizard's first screen: if this never appears, the app did not boot.
  ready: S.patternScreen,
  assertSelectors,
  preflight,
  actions,
};
