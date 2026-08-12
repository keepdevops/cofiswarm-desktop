# CofiSwarm hero video — storyboard

**Format** 1600×900, 30 fps, silent, on-screen captions · **Runtime** ~62s
**Source** real screen capture of the coordinator wizard + composited callouts

The shot list below is the human-readable view of
[`capture/beats.json`](capture/beats.json) — that file is the source of truth.
Change copy there, not here, then re-run overlay + render.

---

## The flow

The video follows the wizard's own three steps as they actually exist in
`ccc_ui/src/layouts/coordinator/`, so nothing is staged that a viewer can't
reproduce:

```
PatternPicker ──▶ ConfigureAgents ──▶ Workspace
  (step 1)          (step 2)           (step 3)
                                        └─ Launch lives HERE, not on Configure
```

That last point matters and is easy to get wrong: `ConfigureAgents`' forward
button reads **“Workspace Prompt →”** and only navigates. The real
**🚀 Launch Agent Swarm** button is in the Workspace header, next to
**⏹ Shutdown Agent Swarm**. The video launches from the Workspace for that
reason.

---

## Shot list

| # | Beat | Chapter | Screen / element | Action filmed | Hold |
|---|------|---------|------------------|---------------|-----:|
| 1 | `01-brand` | CofiSwarm | `.cf-header` | Title plate over the resting UI | 3.0s |
| 2 | `02-patterns` | 1 · Choose a coordinator | `.cf-pattern-grid` | Pointer drifts across the eight pattern cards | 3.5s |
| 3 | `03-pick` | 1 · Choose a coordinator | `.cf-pattern-card--active` | Click **Orchestrator**; card goes active | 3.0s |
| 4 | `04-configure` | 2 · Shape the swarm | `.cf-roster` | **Configure Agents →**; roster seeded from live roles | 3.5s |
| 5 | `05-graph` | 2 · Shape the swarm | `.cf-graph` | Pointer pans the execution graph | 3.5s |
| 6 | `06-edge` | 2 · Shape the swarm | `.cf-graph` | **🔗 Add Edge**, two node clicks, new edge appears | 4.0s |
| 7 | `07-risk` | 3 · Fit it in RAM | `.cf-risk` | RiskAdvisor projection + badge | 4.0s |
| 8 | `08-presets` | 3 · Fit it in RAM | `.cf-graph__presets` | Named graph Save/Load bar | 3.0s |
| 9 | `09-launch` | 4 · Launch | `.cf-workspace__top` | **Workspace Prompt →** then **🚀 Launch Agent Swarm**, DeployProgress bar | 5.0s |
| 10 | `10-prompt` | 5 · Run it | `.cf-composer` | Prompt typed at human speed, sent | 2.5s |
| 11 | `11-stream` | 5 · Run it | `.cf-session__body` | Agents stream; synthesized final lands | 8.0s |
| 12 | `12-stats` | 6 · Watch the metal | `.cf-cachesum` | **📊 Live Statistics** tab, per-backend cache bars | 4.0s |
| 13 | `13-chart` | 6 · Watch the metal | `.cf-chart-wrap` | Expand an agent: cache % + tok/s over time | 4.5s |
| 14 | `14-shutdown` | 6 · Watch the metal | `.cf-btn--danger` | **⏹ Shutdown Agent Swarm**; ↻ LIVE → ○ OFFLINE | 4.0s |
| 15 | `15-outro` | CofiSwarm | — | Closing plate | 3.0s |

Hold times are *after* the action completes, so real runtime per beat is
`action duration + hold`. Total lands at ~60–70s depending on how fast the
swarm launches and streams.

---

## Visual language

- **Chapter chip** — top-left, always present, primary green with a left rule.
  Keeps the viewer oriented in a six-part flow.
- **Caption card** — one sentence, accent-blue left rule, placed on the side
  *away* from the highlighted element (`position` in beats.json).
- **Highlight ring** — 2px primary-green rounded rect with an outward glow,
  drawn around the beat's measured element. No inner fill: the UI underneath
  stays readable.
- **Pointer** — a glowing green dot driven by real mouse events, eased
  in/out. Hover states and drag-to-connect behave exactly as for a human.
- **Title plates** — beats 1 and 15 only, radial vignette over the live UI.

All colours are read from `ccc_ui/src/styles/tokens.css` at render time
(`overlay/theme.mjs`). There is no second palette to keep in sync, and a
renamed token fails the render loudly instead of drifting off-brand.

---

## Deliberate omissions

- **No audio.** The hero use case is a muted autoplay loop.
  [`narration.md`](narration.md) holds the VO script if a narrated cut is
  wanted later.
- **No fake data.** Every number on screen — roster size, cache %, tok/s — is
  whatever the live stack reported during the take. If the coordinator is
  offline, capture warns and the resulting footage shows an empty roster;
  that is a broken take, not a stylistic choice.
- **No sped-up model output.** Beat 11 holds for a real 8s of streaming. If the
  swarm is slow that day, raise the hold rather than time-lapsing it.

---

## Cut variants

| Variant | Command | Use |
|---|---|---|
| Full walkthrough | `npm run build` | README, docs, demos |
| Silent hero loop | `npm run loop` | Site hero — trims the outro plate for a seamless loop |
| Single beat (debug) | `node capture/capture.mjs --only 06-edge` | Re-shoot one shot |
