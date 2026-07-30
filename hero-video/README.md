# hero-video

A captioned walkthrough of the CofiSwarm coordinator, built by **recording the
real UI** and compositing callouts on top. No mockups, no faked numbers.

This directory is a **[herocap](../../herocap/README.md) profile** — the generic
recording engine lives in `../../herocap/` (outside this repo), and everything here is what herocap
cannot know about this app: the beats, the DOM handles, the readiness checks and
four custom actions. Run `npm run doctor` to validate the wiring without
recording anything.

```
capture ──▶ degap ──▶ overlay ──▶ render ──▶ player
 (real)     (cut)     (callouts)   (ffmpeg)   (play/pause/rewind/chapters)
```

| Stage | Command | Reads | Writes |
|---|---|---|---|
| 1. Capture | `npm run capture` | the live UI on `:3000` | `work/base.webm`, `work/timeline.json` |
| 1.5 Degap | `npm run degap` | `work/base.webm`, `work/timeline.json` | `work/base.degapped.mp4`, re-timed `work/timeline.json` |
| 2. Overlay | `npm run overlay` | `work/timeline.json`, `capture/beats.json` | `work/overlays/*.png`, `work/filters.txt`, `work/chapters.json` |
| 3. Render | `npm run render` | `work/*` | `dist/hero.mp4`, `dist/hero.webm`, `dist/poster.jpg` |
| 4. Watch | `npm run serve` | `dist/*` | — |

Stages 1–3 together: `npm run build`. Then `npm run serve` and open
<http://localhost:4173/player/index.html>.

## Running it, end to end

Two things must be up: **the app being filmed**, then **herocap**. In that order —
capture films whatever is on screen, so a half-started app makes a worthless
video.

**1. Bring up cofiswarmdev**

```sh
cd ~/cofiswarmdev
./ccc_scripts/brewctl up          # pgvector + RAG sidecar + proxy + UI
```

**2. Deploy the swarm — a separate step.** `brewctl up` starts *no*
llama-servers; the swarm only exists after a `/api/configure`, which the Launch
button issues.

- open <http://localhost:3000/?layout=coordinator>
- press **🚀 Launch Agent Swarm**
- wait for both toasts: *Swarm launching…* then *Swarm online*
- verify: `curl -s localhost:3002/api/agents` must NOT say "Coordinator offline"
- `./ccc_scripts/brewctl check` shows the llama-servers; wait for weights to finish
  loading, or generation competes with loading and the take runs long

These same steps are declared in [`profile.mjs`](profile.mjs) as `startup`, so
`npm run doctor`, the herocap wizard and the herocap web UI all print them.

**3. Bring up herocap**

```sh
cd ~/herocap
./scripts/herocap web             # browser UI on :4180
# or ./scripts/herocap ui         # terminal wizard
```

**4. Record + build** — in the web UI: app dropdown → **cofiswarm**, then
**doctor**, then **build all** (~7 min). In the wizard: `1` → `d` → `b`. From
here, `npm run build` does the same thing.

**5. Watch it** — the **Preview** pane, or `npm run serve`.

**6. Shut down**

```sh
cd ~/cofiswarmdev
./ccc_scripts/brewctl down        # add --full to also stop pgvector
./ccc_scripts/cofiswarm-3-down.sh # only if llama-servers linger
```

The capture's last beat presses **Shutdown Agent Swarm**, so the swarm is usually
already down when a full build finishes.

## Dead air

Launching a cold swarm means 30–90s of weight loading that the capture has to
sit through — beat `09-launch` waits for **both** deploy toasts (`Swarm
launching…` then `Swarm online`) before beat 10 types a prompt, because
prompting in between submits into a swarm that isn't up yet.

Rather than shorten that wait, capture **records** it: the unwatchable middle
lands in `timeline.json` as a `gaps: [{ from, to, reason }]` entry, keeping a
couple of seconds of the sliding progress bar at each end.

`npm run degap` then splices those spans out of the recording **and** re-times
every beat onto the shortened video in the same step. That ordering is the whole
trick — `overlay.mjs` keys each caption to an absolute `beat.start`, so doing
both at once means overlay and render need no notion of gaps at all. `render.sh`
picks up `base.degapped.mp4` automatically when it exists.

It's idempotent (`degapped: true` guards a second splice) and keeps the original
timings in `work/timeline.raw.json`. To start over:

```bash
mv work/timeline.raw.json work/timeline.json && rm -f work/base.degapped.mp4
```

`npm run degap -- --dry-run` prints the cut and the new beat times without
writing anything. The re-timing math is unit-tested: `npm test`.

> **Preview over a server that honours HTTP `Range`.** Browsers seek a `<video>`
> with byte-range requests; a server that ignores them (notably
> `python3 -m http.server`) makes the scrub bar and every chapter button look
> broken while the video itself plays fine. `npm run serve` uses
> [`../../herocap/player/serve.mjs`](../../herocap/player/serve.mjs), which supports ranges. Opening
> `../../herocap/player/index.html` directly off disk also seeks fine, but the browser will
> block the `dist/chapters.json` fetch and the player falls back to its built-in
> chapter list (it says so in the status line).

---

## First-time setup

```sh
cd hero-video
npm install          # playwright-core only; reuses the Chromium already cached
```

Requirements, all already present on this machine:

- **ffmpeg** with `libx264` + `libvpx-vp9` (`brew install ffmpeg`)
- **Node ≥ 18**
- **A Chromium build** — resolved automatically from
  `~/Library/Caches/ms-playwright/chromium-*`, falling back to
  `/Applications/Google Chrome.app`. Override with `HERO_CHROME=/path/to/binary`.

`playwright-core` deliberately ships **no** browser download, so `npm install`
here never pulls hundreds of MB.

---

## Before capturing: the stack must be live

This is the part that decides whether you get a good take. Capture films
whatever is on screen — if the coordinator is offline you get an empty roster, no
risk advisor and no tok/s, and the video is worthless.

```sh
cd ~/cofiswarmdev
./ccc_scripts/brewctl check    # optional: what llama-servers are already running
./ccc_scripts/brewctl down     # optional: clean slate
./ccc_scripts/brewctl up       # start the stack (spawns NO inference servers itself)
```

> `brewctl` is not on `$PATH` — invoke it as `./ccc_scripts/brewctl`. There is no
> `brewctl reap`; the subcommands are `check`, `agents`, `launch`, `shutdown`,
> `up`, `down`, `rag`.

Then open the UI and press **🚀 Launch Agent Swarm** — `brewctl up` alone does
not spawn llama-servers; the swarm only exists after a `/api/configure`, which
the Launch button issues.

Verify:

```sh
curl -s localhost:3002/api/agents | head -c 200   # must NOT say "Coordinator offline"
```

Capture runs its own preflight and prints a loud warning if the coordinator is
down. To make that fatal instead:

```sh
HERO_REQUIRE_LIVE=1 npm run capture
```

> **Note on beat 9.** The video films a launch, so a swarm that is *down* gives
> the best take: the deploy handshake (both toasts) and the progress bar are all
> on film, and the long weight-loading wait is recorded as dead air for `degap`
> to cut.
>
> A swarm that is already **up** is handled, not fatal — three different ways,
> and it is worth knowing which you will get:
>
> - Launch button greyed → the beat logs `⚠ Launch button already disabled` and
>   films the disabled state.
> - Button live but the config is unchanged → `/api/configure` is a no-op, so
>   **no toasts fire at all**. The beat sees `.cf-live`, says so, and proceeds.
> - Button live and a redeploy happens → the handshake fires and is filmed.
>
> There is one real cost to a cold start: `07-risk` fails, because RiskAdvisor
> needs `/api/swarm-config`, which only answers after a deploy — and beat 7 runs
> *before* beat 9. Either accept that one failed beat, or pre-launch and accept
> that the handshake may not be on film.

---

## Editing the video

**Copy changes are cheap.** Captions, chapter titles and hold times live in
[`capture/beats.json`](capture/beats.json) — the single source of truth for all
three stages plus the player's chapter menu. Change wording there and re-run:

```sh
npm run overlay && npm run render      # seconds, no re-capture, no live stack
```

**Re-shoot only when the UI or an action changes:**

```sh
npm run capture -- --only 06-edge,07-risk          # one or more beats
npm run capture -- --keep-open                     # leave the browser up to debug
```

**Selector changes** go in [`capture/selectors.mjs`](capture/selectors.mjs) —
nothing else hardcodes a DOM handle. `assertSelectors()` checks the boot
selectors up front, so a renamed class fails in the first second with the
selector named, instead of timing out 40s into a take.

**New shots** need a beat entry in `beats.json` plus a matching function in
[`capture/actions.mjs`](capture/actions.mjs), and generic ones come free from
`../../herocap/actions/builtin.mjs`. An unknown `action` name fails the
run and lists the valid ones.

---

## Colour and the palette rule

`../../herocap/core/theme.mjs` **parses the tokens file named by `themeTokens` in
[`profile.mjs`](profile.mjs)** — here `ccc_ui/src/styles/tokens.css` — at render
time rather than copying values. There is no duplicate palette to drift, and if a
token is renamed the render fails naming the missing variable.

The one exception is `../../herocap/player/player.css`, which is a standalone page
that cannot import the app cascade — its `:root` block mirrors the tokens and is the only
place raw hex appears. Keep them in sync by hand.

---

## Cut variants

```sh
npm run build      # full ~62s walkthrough → dist/hero.mp4 + hero.webm
npm run loop       # trims the outro plate for a seamless silent hero loop
```

Embedding the hero loop:

```html
<video autoplay muted loop playsinline poster="poster.jpg">
  <source src="hero.webm" type="video/webm">
  <source src="hero.mp4"  type="video/mp4">
</video>
```

`autoplay` requires `muted`; both files are encoded with no audio track at all,
so that is satisfied by construction.

---

## If captions drift out of sync

Timings come from the recorder's wall clock, while fades are applied against the
encoded video's presentation timestamps. These normally agree within ~200ms. If a
take drifts, nudge every caption without re-capturing:

```sh
npm run render -- --offset 0.4     # captions 0.4s later
npm run render -- --offset -0.25   # 0.25s earlier
```

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `UI not reachable at http://localhost:3000` | dev server down — start it, or `--url` at a built app |
| `COORDINATOR OFFLINE` warning | see *Before capturing* above; the take will be empty |
| `showRisk: no .cf-risk panel` | RiskAdvisor needs host memory + models; coordinator isn't serving `/api/swarm-config` |
| `drawEdge: edge count did not grow` | the chosen node pair is already connected — pick a different pair in `actions.drawEdge` |
| `watchStream: no reply started` | prompt accepted but nothing generated — check `/api/agents` and the proxy log |
| `UI does not match selectors.mjs` | coordinator markup changed — update `capture/selectors.mjs` |
| `No Chromium found` | set `HERO_CHROME=/path/to/chromium` |
| Player says *cannot load the video* | `dist/` is empty — run `npm run render` |
| Player shows *using built-in chapter list* | expected over `file://`; use `npm run serve` for the real one |
| Scrub bar and chapter jumps do nothing | previewing through a server that ignores `Range` — use `npm run serve` |

A capture with any failed beat **exits non-zero** and lists the failures, so a
scripted render can't quietly publish a video with missing scenes.

---

## Files

```
hero-video/                  ← the profile (this app)
├── profile.mjs              wires it all together for herocap
├── capture/
│   ├── beats.json         ← source of truth: chapters, captions, timings, actions
│   ├── selectors.mjs        every DOM handle, in one place
│   ├── actions.mjs          the 15 CofiSwarm-specific actions
│   ├── deploy.mjs           the two-toast deploy handshake
│   ├── stream.mjs           waiting for a streamed answer to finish
│   └── graph.mjs            choosing an unconnected node pair to draw
├── storyboard.md            shot list and visual language
├── narration.md             VO script for a narrated cut
├── work/                    intermediates (gitignored)
└── dist/                    encoded output (gitignored)

../../herocap/                  ← the engine (app-agnostic, reusable)
├── cli.mjs                  capture | degap | overlay | render | build | serve | doctor
├── core/                    profile, capture loop, cursor, gaps, degap, overlay, theme, render.sh
├── actions/builtin.mjs      generic actions: click, hover, type, scroll, tabTo, …
└── player/                  play / pause / rewind / scrub / chapter jumps
```

`dist/` and `work/` are gitignored — encoded video is a large binary that should
be regenerated, not committed.
