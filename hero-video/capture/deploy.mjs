/**
 * The deploy handshake: what has to be true before anyone types a prompt.
 *
 * Clicking Launch runs useAppHandlers.handleDeployed (ccc_ui/src/hooks), which
 * emits exactly two toasts:
 *
 *   1. "Swarm launching — waiting for health check…"  (info)    on the click
 *   2. "Swarm online"                                 (success) once healthy
 *
 * Both must land before the composer is usable — prompting between them submits
 * into a swarm that is still loading weights, which is what made 11-stream fail.
 *
 * Toasts self-dismiss after 4s (ToastManager DURATIONS), so they are awaited
 * sequentially; toast 1 is long gone by the time toast 2 arrives.
 */

import { S } from './selectors.mjs';
import { markDeadAir } from '../../../herocap/core/gaps.mjs';

// Toast 1 is NOT immediate: handleDeployed only runs once the /api/configure
// POST resolves, which on a cold 13-agent deploy is 10-20s. Budget for that,
// not for the click.
const LAUNCHING_TIMEOUT_MS = 60000;
// Both waits are armed at click time, so the online budget has to cover the
// configure POST *and* the health poll that only starts once it returns:
// handleDeployed polls every 2s for 90s and then gives up emitting NO toast.
// Outlast the app so a timeout here means a failed deploy, not an impatient us.
const ONLINE_TIMEOUT_MS = LAUNCHING_TIMEOUT_MS + 95000;

// Weight loading is 30-90s of an unchanging progress bar. Keep a beat of it at
// each end — the bar sliding, then the toast landing — and mark the rest as a
// gap for build/degap.mjs to cut. Cutting less than MIN is not worth a splice.
const KEEP_HEAD_S = 2.5;
const KEEP_TAIL_S = 1.0;
const MIN_GAP_S = 1.5;

const toastWith = (page, text) => page.locator(S.toast).filter({ hasText: text }).first();

/**
 * Wait for both deploy toasts. Records the unwatchable middle of the wait on
 * `gaps` so it can be cut from the final video without desyncing captions.
 *
 * @param page    Playwright page
 * @param ctx     { log, since, gaps } — `since()` is the recording clock in
 *                seconds; `gaps` is the shared array capture.mjs writes to
 *                timeline.json. Both are optional so a caller that does not
 *                care about dead air still gets the waiting behaviour.
 * @throws if the "Swarm online" toast never appears.
 */
export async function waitForDeployHandshake(page, { log, since, gaps } = {}) {
  const say = log || (() => {});

  // Arm BOTH waits before awaiting either. Each toast lives for only 4s, and
  // neither fires at a predictable moment — toast 1 waits on the configure POST,
  // toast 2 on the health poll. Watching them one at a time means whichever
  // fires while we are not looking is missed outright, which is how the 8s
  // budget on toast 1 "lost" a toast that had in fact fired late. Playwright
  // polls from the moment waitFor is called, so arming up front cannot miss one.
  const seen = (text, timeout) => toastWith(page, text)
    .waitFor({ state: 'visible', timeout })
    .then(() => true, () => false);
  const launchingSeen = seen('Swarm launching', LAUNCHING_TIMEOUT_MS);
  const onlineSeen = seen('Swarm online', ONLINE_TIMEOUT_MS);

  // A no-op deploy emits NO toasts at all: if the swarm is already up with an
  // identical config, /api/configure changes nothing, handleDeployed never runs,
  // and waiting for the handshake would fail on a perfectly healthy stack. The
  // point of this gate is "the swarm is usable before we prompt", and an ONLINE
  // badge proves that just as well as the toast does.
  //
  // It must be the ONLINE state, not merely the badge's presence: `.cf-live` is
  // always rendered and only gains `--off` when offline (Workspace.js), so
  // testing `.cf-live` alone is always true — which silently short-circuited
  // this gate on every run, including genuinely cold ones.
  const alreadyLive = await page.locator(S.liveBadgeOnline).first()
    .isVisible().catch(() => false);

  // The indeterminate DeployProgress bar is the shot while we wait. On a warm
  // stack it may already have resolved, so its absence is not fatal.
  try {
    await page.locator(S.deployProgress).first()
      .waitFor({ state: 'visible', timeout: 6000 });
    say('  deploy progress visible');
  } catch {
    say('  deploy progress never appeared (warm stack?) — continuing');
  }

  if (alreadyLive) {
    // Give the handshake a brief chance to show up anyway (a re-deploy of a live
    // swarm still toasts), but never block the beat on toasts that a no-op
    // configure will not send.
    const sawAny = await Promise.race([
      launchingSeen, onlineSeen, page.waitForTimeout(8000).then(() => false),
    ]);
    say(sawAny
      ? '  swarm was already live and the deploy handshake fired anyway'
      : '  swarm was already live (.cf-live) and the config was unchanged — no ' +
        'handshake to wait for; safe to prompt');
    return;
  }

  if (await launchingSeen) {
    say('  toast 1/2: Swarm launching — waiting for health check…');
  } else {
    // Not fatal on its own: toast 2 is the assertion that the swarm is usable.
    say(`  ⚠ toast 1/2 ("Swarm launching") never appeared in ` +
        `${LAUNCHING_TIMEOUT_MS / 1000}s — /api/configure may be wedged`);
  }

  // Timed from AFTER toast 1, so the keep-head margin below can never cut over
  // it however long the configure POST took.
  const waitFrom = since ? since() : null;
  if (!(await onlineSeen)) {
    throw new Error(
      'launch: the "Swarm online" toast never appeared within ' +
      `${ONLINE_TIMEOUT_MS / 1000}s, and the workspace never showed a live badge. ` +
      'handleDeployed polls for 90s then gives up silently — the swarm did not ' +
      'come up. Check /api/agents and the proxy log.');
  }

  const onlineAt = since ? since() : null;
  const waited = waitFrom === null ? 0 : onlineAt - waitFrom;
  say(`  toast 2/2: Swarm online ${waited.toFixed(1)}s after toast 1 — safe to prompt`);

  if (waitFrom !== null) {
    markDeadAir(gaps, {
      from: waitFrom,
      to: onlineAt,
      reason: 'waiting for the "Swarm online" health check (weight loading)',
      keepHead: KEEP_HEAD_S,
      keepTail: KEEP_TAIL_S,
      minGap: MIN_GAP_S,
      log,
    });
  }
}
