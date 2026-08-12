/**
 * CofiSwarm-specific herocap actions, one per `action` name in beats.json that
 * the built-ins cannot express.
 *
 * Contract: async (page, ctx) => void, where
 * ctx = { beat, cursor, log, pacing, since, gaps, state }. An action drives the
 * UI to the state the beat should show; the engine handles timing, highlight
 * measurement and the video stream around it.
 *
 * Rules:
 *  - Never swallow a failure. A beat that cannot reach its state throws, and
 *    capture.mjs records the beat as failed with the reason (fail loudly).
 *  - Never assert on model output text — that varies per run. Assert on
 *    structure (a bubble appeared, a tab activated).
 */

import { S, buttonByText } from './selectors.mjs';
import { glideClick, glideTo, showCursor, centerOf } from '../../../herocap/core/cursor.mjs';
import { waitForDeployHandshake } from './deploy.mjs';
import { waitForAnswer, scrollThroughAnswer, watchAnswerStream } from './stream.mjs';
import { pickUnconnectedPair, removeEdge } from './graph.mjs';

const settle = (page, pacing) => page.waitForTimeout(Math.round(pacing.settle * 1000));

/** Wait for a locator, with the beat named in the failure so the log is useful. */
async function need(page, sel, label, timeout = 20000) {
  const loc = page.locator(sel).first();
  try {
    await loc.waitFor({ state: 'visible', timeout });
  } catch (err) {
    throw new Error(`beat "${label}": selector ${sel} never became visible — ${err.message}`);
  }
  return loc;
}

export const actions = {
  // ── Beat 1: brand plate ────────────────────────────────────────────────────
  async brand(page, { pacing }) {
    await need(page, S.header, 'brand');
    await showCursor(page, false);
    await settle(page, pacing);
  },

  // ── Beat 2: the pattern grid ───────────────────────────────────────────────
  async showPatterns(page, { cursor, pacing }) {
    const grid = await need(page, S.patternGrid, 'showPatterns');
    const { x, y } = await centerOf(grid, 'pattern grid');
    await glideTo(page, cursor, x, y - 60, 700);
    await settle(page, pacing);
  },

  // ── Beat 3: select a pattern card by id ────────────────────────────────────
  async pickPattern(page, { beat, cursor, log }) {
    const want = beat.pattern || 'orchestrator';
    const cards = page.locator(S.patternCard);
    const n = await cards.count();
    if (n === 0) throw new Error('pickPattern: no pattern cards rendered');

    // Cards carry no id attribute, so match on the visible name. Kept in sync
    // with PATTERNS in coordinatorData.js.
    const NAMES = {
      orchestrator: 'Orchestrator',
      fanout: 'Fan-Out',
      hierarchical: 'Hierarchical',
      pipeline: 'Sequential Pipeline',
      router: 'Router',
      swarm: 'Parallel Swarm',
      debate: 'Debate',
      reflective: 'Reflective Loop',
    };
    const label = NAMES[want];
    if (!label) throw new Error(`pickPattern: unknown pattern id "${want}"`);

    const card = page.locator(S.patternCard).filter({ hasText: label }).first();
    await glideClick(page, cursor, card, `pattern card "${label}"`, 700);
    await page.locator(S.patternCardActive).first()
      .waitFor({ state: 'visible', timeout: 5000 });
    log(`  selected pattern: ${label}`);
  },

  // ── Beat 4: advance to Configure, land on the roster ──────────────────────
  async goConfigure(page, { cursor, pacing, log }) {
    const cta = await need(page, S.toConfigure, 'goConfigure');
    await glideClick(page, cursor, cta, 'Configure Agents →', 650);
    await need(page, S.configureScreen, 'goConfigure', 25000);
    const roster = await need(page, S.roster, 'goConfigure');
    const count = await page.locator(S.rosterItem).count();
    if (count === 0) throw new Error('goConfigure: roster is empty — is the coordinator serving roles?');
    log(`  roster seeded with ${count} agents`);
    const { x, y } = await centerOf(roster, 'roster');
    await glideTo(page, cursor, x, y, 700);
    await settle(page, pacing);
  },

  // ── Beat 5: pan across the execution graph ────────────────────────────────
  async showGraph(page, { cursor, pacing, log }) {
    const graph = await need(page, S.graph, 'showGraph');
    const nodes = await page.locator(S.graphNode).count();
    const edges = await page.locator(S.graphEdge).count();
    if (nodes === 0) throw new Error('showGraph: graph rendered no nodes');
    log(`  graph: ${nodes} nodes, ${edges} edges`);
    const box = await graph.boundingBox();
    // Drift the pointer left→right across the canvas so the shot has motion.
    await glideTo(page, cursor, box.x + box.width * 0.25, box.y + box.height * 0.5, 500);
    await glideTo(page, cursor, box.x + box.width * 0.75, box.y + box.height * 0.45, 900);
    await settle(page, pacing);
  },

  // ── Beat 6: draw a new edge with two-click Add Edge mode ──────────────────
  async drawEdge(page, { beat, cursor, log }) {
    const before = await page.locator(S.graphEdge).count();
    // Read the graph and choose a pair that is not connected yet, rather than
    // assuming one — a denser preset can already have the pair we would guess.
    const pair = await pickUnconnectedPair(page);
    log(`  connecting ${pair.fromName} → ${pair.toName} ` +
        `(${pair.knownEdges} edges already drawn)`);
    if (pair.unparsed > 0) {
      log(`  ⚠ ${pair.unparsed} edge label(s) did not match the expected ` +
          '"Delete edge from A to B" — those edges were treated as absent');
    }

    const addEdge = buttonByText(page, '.cf-graph__tools', 'Add Edge');
    await glideClick(page, cursor, addEdge, 'Add Edge', 600);

    const nodes = page.locator(S.graphNode);
    await glideClick(page, cursor, nodes.nth(pair.from), `source: ${pair.fromName}`, 700);
    await glideClick(page, cursor, nodes.nth(pair.to), `target: ${pair.toName}`, 800);

    const after = await page.locator(S.graphEdge).count();
    if (after <= before) {
      throw new Error(
        `drawEdge: edge count did not grow (${before} → ${after}) even though ` +
        `${pair.fromName} → ${pair.toName} was read as unconnected. The graph ` +
        'markup or the edge aria-labels probably changed — check capture/graph.mjs.');
    }
    log(`  drew an edge: ${before} → ${after}`);
    // Leave add-edge mode so the next beat is not showing a modal hint.
    await glideClick(page, cursor, addEdge, 'Add Edge (off)', 500);

    // Then undo it, held on screen first so the shot still shows what was drawn.
    // Set "undoEdge": false in beats.json to leave the edge behind.
    if (beat.undoEdge === false) return log('  keeping the new edge (undoEdge: false)');
    await page.waitForTimeout(Math.round((beat.showEdgeFor ?? 2.5) * 1000));
    await removeEdge(page, pair);
    const final = await page.locator(S.graphEdge).count();
    log(final === before
      ? `  undid it: ${after} → ${final} — graph left as it was found`
      : `  ⚠ after undo the count is ${final}, expected ${before}`);
  },

  // ── Beat 7: the RAM / KV-cache risk advisor ───────────────────────────────
  async showRisk(page, { cursor, pacing, log }) {
    const risk = page.locator(S.risk).first();
    if (await risk.count() === 0) {
      throw new Error(
        'showRisk: no .cf-risk panel. RiskAdvisor renders only once host memory + models ' +
        'are known — the coordinator is probably not serving /api/swarm-config yet.');
    }
    const badge = page.locator(S.riskBadge).first();
    if (await badge.count() > 0) log(`  risk badge: ${(await badge.innerText()).trim()}`);
    const { x, y } = await centerOf(risk, 'risk advisor');
    await glideTo(page, cursor, x, y, 700);
    await settle(page, pacing);
  },

  // ── Beat 8: named graph presets ───────────────────────────────────────────
  async showPresets(page, { cursor, pacing, log }) {
    const bar = page.locator(S.presets).first();
    if (await bar.count() === 0) throw new Error('showPresets: .cf-graph__presets missing');
    const opts = await page.locator(`${S.presetLoad} option`).count();
    log(`  saved graphs in picker: ${Math.max(0, opts - 1)}`);
    const { x, y } = await centerOf(bar, 'preset bar');
    await glideTo(page, cursor, x, y, 650);
    await settle(page, pacing);
  },

  // ── Beat 9: cross to the Workspace and launch the swarm ───────────────────
  async launch(page, { cursor, log, since, gaps }) {
    const toWs = await need(page, S.toWorkspace, 'launch');
    await glideClick(page, cursor, toWs, 'Workspace Prompt →', 650);
    await need(page, S.workspaceScreen, 'launch', 20000);

    const launchBtn = page.locator(S.launchBtn).first();
    if (await launchBtn.isDisabled()) {
      // Already-launched swarms leave the button greyed; that is a valid state
      // to film, but say so rather than silently filming a dead click. No
      // handshake to wait for either — the toasts only fire on a real deploy.
      log('  ⚠ Launch button already disabled — swarm appears to be up; filming as-is');
      return;
    }
    await glideClick(page, cursor, launchBtn, '🚀 Launch Agent Swarm', 750);
    // Both deploy toasts must land before beat 10 types anything.
    await waitForDeployHandshake(page, { log, since, gaps });
  },

  // ── Beat 10: type a prompt, human-paced ───────────────────────────────────
  async prompt(page, { beat, cursor, pacing, log, state }) {
    const text = beat.text;
    if (!text) throw new Error('prompt: beat is missing a "text" field');
    const input = await need(page, S.composerInput, 'prompt', 30000);
    await glideClick(page, cursor, input, 'composer input', 700);
    await input.fill('');
    await input.pressSequentially(text, { delay: pacing.typeDelay });
    log(`  typed ${text.length} chars`);
    // Arm the stream watcher BEFORE submitting — a response that lands while
    // nothing is listening is missed, and beat 11 needs it to know when the run
    // has actually finished rather than guessing from the rendered text.
    if (state) state.answerStream = watchAnswerStream(page, { budgetS: beat.answerBudget || 600 });
    // Submit with Return, the way a person actually sends it — the composer
    // handles Enter (Workspace.js onKey) and Shift+Enter is the newline.
    await settle(page, pacing);
    await input.press('Enter');
    log('  submitted with Enter');
  },

  // ── Beat 11: let the agents stream, then show the finished answer ─────────
  async watchStream(page, { beat, log, since, gaps, state }) {
    await showCursor(page, false);
    await need(page, S.sessionBody, 'watchStream');
    const before = await page.locator(S.message).count();
    // A reply is either the typing indicator or a new bubble. Wait for either,
    // then wait for the answer itself — cutting away mid-generation films a
    // half-written answer, which is the whole point of the beat.
    const budget = Math.round((beat.startWithin || beat.hold || 8) * 1000);
    const started = await Promise.race([
      page.locator(S.typing).first().waitFor({ state: 'visible', timeout: budget })
        .then(() => 'typing').catch(() => null),
      page.waitForFunction(
        ([sel, n]) => document.querySelectorAll(sel).length > n,
        [S.message, before], { timeout: budget },
      ).then(() => 'bubble').catch(() => null),
    ]);
    if (!started) {
      throw new Error(
        'watchStream: no reply started within the beat budget. The coordinator accepted the ' +
        'prompt but produced nothing — check /api/agents and the proxy log.');
    }
    log(`  stream started (${started})`);
    await waitForAnswer(page, {
      log, since, gaps,
      stream: state?.answerStream,
      budgetS: beat.answerBudget || 600,
    });
    await scrollThroughAnswer(page, { log, seconds: beat.scrollSeconds || 6 });
  },

  // ── Beat 12: Live Statistics tab ──────────────────────────────────────────
  async showStats(page, { cursor, pacing, log }) {
    const statsTab = page.locator(S.tab).filter({ hasText: 'Live Statistics' }).first();
    if (await statsTab.count() === 0) throw new Error('showStats: Live Statistics tab not found');
    await glideClick(page, cursor, statsTab, 'Live Statistics tab', 700);
    const rows = page.locator(S.agentRow);
    await rows.first().waitFor({ state: 'visible', timeout: 15000 });
    log(`  ${await rows.count()} agent rows`);
    await settle(page, pacing);
  },

  // ── Beat 13: expand a per-agent chart (cache % + tok/s) ───────────────────
  async expandChart(page, { cursor, pacing, log }) {
    const toggle = page.locator(S.chartToggle).first();
    if (await toggle.count() === 0) throw new Error('expandChart: no .cf-chart-toggle present');
    await glideClick(page, cursor, toggle, 'chart toggle', 700);
    const chart = page.locator(S.chartWrap).first();
    await chart.waitFor({ state: 'visible', timeout: 10000 });
    log('  chart expanded (cache % + tok/s)');
    await showCursor(page, false);
    // Let real samples accumulate so the plotted lines actually move.
    await page.waitForTimeout(2200);
    await settle(page, pacing);
  },

  // ── Beat 14: shut the swarm down ──────────────────────────────────────────
  async shutdown(page, { cursor, log }) {
    const btn = page.locator(S.shutdownBtn).first();
    if (await btn.count() === 0) throw new Error('shutdown: ⏹ Shutdown Agent Swarm button missing');
    await glideClick(page, cursor, btn, '⏹ Shutdown Agent Swarm', 800);
    // The LIVE badge flips to ○ OFFLINE on the next poll; that flip is the shot.
    try {
      await page.waitForFunction(
        (sel) => /OFFLINE/.test(document.querySelector(sel)?.textContent || ''),
        S.liveBadge, { timeout: 20000 });
      log('  badge flipped to ○ OFFLINE');
    } catch {
      log('  ⚠ badge still LIVE after 20s — shutdown may still be reaping');
    }
  },

  // ── Beat 15: outro ────────────────────────────────────────────────────────
  async outro(page, { pacing }) {
    await showCursor(page, false);
    await settle(page, pacing);
  },
};
