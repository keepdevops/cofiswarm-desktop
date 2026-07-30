/**
 * Showing the answer, not just the fact that one started.
 *
 * There is no DOM "generation finished" signal to key on: the streaming bubble
 * (Workspace.js `awaiting`) and the committed message render identical markup,
 * the `.cf-msg` count is the same before and after (the reply is appended as
 * `awaiting` clears), and `.cf-send` stays disabled either way because the draft
 * is cleared on submit.
 *
 * So completion comes from the app's own data source: the POST /api/orchestrate
 * SSE stream. `response.finished()` resolves exactly when that body closes.
 * Text quiescence is kept only as a fallback and as a "React has committed the
 * final text" settle — never as the sole signal, because the typing placeholder
 * is "● ● ●", five perfectly stable characters that quiescence alone reads as a
 * finished five-character answer.
 *
 * Nothing here asserts on WHAT the model said — only that an answer exists,
 * grew, and finished. Model output varies per run.
 */

import { S } from './selectors.mjs';
import { markDeadAir } from '../../../herocap/core/gaps.mjs';

const POLL_MS = 500;

// Which route carries the answer depends on the mode: the coordinator/swarm path
// streams from /api/architect/stream (api/streamApi.stream.js), the Python
// orchestrate modes from /api/orchestrate/stream (api/orchestrateApi.stream.js).
// Matching only one of them means silently getting no signal at all.
const STREAM_ROUTE = /^\/api\/(architect|orchestrate)(\/stream)?$/;

/** An answer this short is a placeholder or an error, not a reply worth filming. */
const SUSPICIOUSLY_SHORT = 40;

/**
 * Arm a watcher for the answer stream. MUST be called before the prompt is
 * submitted — a response that lands while nothing is listening is missed.
 *
 * Returns a plain mutable record, NOT a promise, and deliberately so: the caller
 * must never be able to block on the network. Awaiting the response here is what
 * made a wrong route matcher hang for the entire 600s budget instead of falling
 * back to the DOM after a few seconds.
 */
export function watchAnswerStream(page, { budgetS = 600 } = {}) {
  const seen = { responded: false, closed: false, error: null, status: null };
  page.waitForResponse(
    (r) => {
      try {
        return STREAM_ROUTE.test(new URL(r.url()).pathname)
          && r.request().method() === 'POST';
      } catch {
        return false;
      }
    },
    { timeout: budgetS * 1000 },
  ).then(async (res) => {
    seen.responded = true;
    seen.status = res.status();
    const err = await res.finished().catch((e) => e);
    if (err) seen.error = err;
    else seen.closed = true;
  }, () => { /* no matching response in budget — the DOM is the fallback */ });
  return seen;
}

/**
 * Character count of the newest coordinator bubble, or -1 for "no answer text
 * yet" — which is what the typing placeholder must count as, or quiescence
 * fires on it.
 */
function answerChars(page) {
  return page.evaluate(({ bubbleSel, typingSel }) => {
    const els = document.querySelectorAll(bubbleSel);
    const el = els[els.length - 1];
    if (!el) return -1;
    if (el.querySelector(typingSel)) return -1;
    return (el.innerText || '').length;
  }, { bubbleSel: `${S.msgCoordinator} ${S.msgBubble}`, typingSel: S.typing });
}

/** Wait for the rendered text to stop changing. Returns { chars, settled }. */
async function untilQuiescent(page, { deadline, stableS }) {
  let chars = 0;
  let seen = null;
  let lastGrowth = Date.now();

  while (Date.now() < deadline) {
    chars = await answerChars(page);
    if (chars < 0) {
      // Still on the placeholder: there is no answer text to be stable about.
      seen = null;
      lastGrowth = Date.now();
    } else if (chars !== seen) {
      seen = chars;
      lastGrowth = Date.now();
    } else if (Date.now() - lastGrowth >= stableS * 1000) {
      return { chars, settled: true };
    }
    await page.waitForTimeout(POLL_MS);
  }
  return { chars: Math.max(0, chars), settled: false };
}

/**
 * Let the run finish, then leave the finished answer on screen. The wait itself
 * is marked as dead air past the first few seconds — text appearing is worth
 * watching, several minutes of it is not, and build/degap.mjs cuts the middle.
 *
 * @returns { chars, settled, viaStream }
 * @throws if no answer text ever renders.
 */
export async function waitForAnswer(page, {
  log, since, gaps, stream, budgetS = 600, stableS = 4,
} = {}) {
  const say = log || (() => {});
  const startedAt = since ? since() : null;
  const deadline = Date.now() + budgetS * 1000;

  // The rendered DOM is the driver and it is bounded by `deadline`. The network
  // signal only corroborates afterwards — it can never stall the beat.
  const { chars, settled } = await untilQuiescent(page, { deadline, stableS });

  let viaStream = false;
  if (stream) {
    if (!stream.responded) {
      say('  ⚠ no POST to /api/architect/stream or /api/orchestrate/stream was ' +
          'seen — completion judged from the rendered text alone');
    } else if (stream.error) {
      // Loud, not fatal: partial text may still be worth filming, but a hero
      // video must not quietly show a failed run.
      say(`  ⚠ answer stream did not close cleanly: ${stream.error.message || stream.error}`);
    } else if (stream.closed) {
      viaStream = true;
      say(`  answer stream closed (HTTP ${stream.status})`);
    } else {
      say(`  ⚠ answer stream (HTTP ${stream.status}) was still open when the text ` +
          'settled — the answer may continue after this shot');
    }
  }

  if (chars === 0) {
    throw new Error(
      'waitForAnswer: the coordinator bubble never rendered any text. The stream ' +
      'opened but delivered nothing — check the proxy log and /api/agents.');
  }
  if (!settled) {
    say(`  ⚠ answer still changing after ${budgetS}s (${chars} chars) — filming it truncated`);
  } else if (chars < SUSPICIOUSLY_SHORT) {
    say(`  ⚠ answer settled at only ${chars} chars — that is a placeholder or an ` +
        'error, not a reply; check the run before publishing');
  } else {
    const took = startedAt == null ? null : since() - startedAt;
    say(`  answer complete: ${chars} chars` +
        (took == null ? '' : ` in ${took.toFixed(1)}s`) +
        (viaStream ? ' (confirmed by stream close)' : ' (text quiescence only)'));
  }

  if (startedAt !== null) {
    markDeadAir(gaps, {
      from: startedAt,
      to: since(),
      reason: 'waiting for the answer to finish generating',
      keepHead: 6,      // keep the text visibly streaming in
      keepTail: 1.5,
      log,
    });
  }
  return { chars, settled, viaStream };
}

/**
 * Walk the transcript down over `seconds` so the whole answer is legible on
 * film instead of only its first screenful. No-ops when it already fits.
 */
export async function scrollThroughAnswer(page, { log, seconds = 6, steps = 40 } = {}) {
  const say = log || (() => {});
  const metrics = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el ? { scroll: el.scrollHeight, client: el.clientHeight } : null;
  }, S.sessionBody);
  if (!metrics) throw new Error('scrollThroughAnswer: .cf-session__body is missing');

  const overflow = metrics.scroll - metrics.client;
  if (overflow <= 8) {
    say('  answer fits on screen — no scroll needed');
    return;
  }

  // Start at the top of the answer rather than the top of the whole transcript:
  // the prompt bubble is already on film from beat 10.
  const from = await page.evaluate((sel) => {
    const els = document.querySelectorAll(sel);
    const el = els[els.length - 1];
    const body = el && el.closest('.cf-session__body');
    if (!el || !body) return 0;
    return Math.max(0, el.offsetTop - body.offsetTop - 24);
  }, S.msgCoordinator);

  say(`  scrolling the answer ${Math.round(from)} → ${Math.round(overflow)} over ${seconds}s`);
  const wait = Math.max(16, Math.round((seconds * 1000) / steps));
  for (let i = 0; i <= steps; i++) {
    // easeInOutSine: creeps in, creeps out — a linear crawl reads as a machine.
    const eased = 0.5 - Math.cos((i / steps) * Math.PI) / 2;
    const top = from + (overflow - from) * eased;
    await page.evaluate(([sel, y]) => {
      const el = document.querySelector(sel);
      if (el) el.scrollTop = y;
    }, [S.sessionBody, top]);
    await page.waitForTimeout(wait);
  }
}
