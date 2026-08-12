# CofiSwarm hero video — narration script

The rendered video is **silent by design**. This is the voice-over script for a
narrated cut, timed to the same beats.

- **Total** ~62s · **Word count** ~150 · **Pace** ~145 wpm (unhurried)
- Timings are the *nominal* beat starts from `capture/beats.json`. After a real
  capture, `work/timeline.json` has the measured ones — use those to cut audio.
- Tone: technical, unembellished. No superlatives, no "revolutionary". The
  product claim is specific — local, multi-model, on one machine.

---

## Script

**[0:00 — brand plate]**
> CofiSwarm runs multi-agent swarms on your own hardware. Local models, local
> inference, no API calls leaving the machine.

**[0:04 — pattern grid]**
> Start by choosing how the agents should collaborate. Eight coordination
> patterns — orchestrator, fan-out, pipeline, router, debate, and more.

**[0:11 — pick orchestrator]**
> Orchestrator puts one lead agent in charge: it decomposes the goal and
> delegates to specialists.

**[0:15 — roster]**
> The roster seeds from your live swarm config — real local model paths, real
> backends. MLX, vLLM and llama.cpp side by side.

**[0:22 — graph]**
> The pattern is drawn as an execution graph. Nodes are agents; edges are the
> flow of work between them.

**[0:26 — draw an edge]**
> Draw your own edge and the coordinator runs the graph you drew, as a DAG.
> Add a feedback loop and it runs as bounded iteration instead.

**[0:31 — risk advisor]**
> Before anything loads, the risk advisor projects the KV-cache footprint
> against your actual RAM — and can auto-tune per-agent context to fit.

**[0:37 — presets]**
> Save a graph by name, reload it later, or promote it to its own coordinator
> mode.

**[0:41 — launch]**
> One click spawns every inference server, folding agents that share a model
> onto a single process.

**[0:47 — prompt]**
> Then you prompt the team, not a model.

**[0:50 — streaming]**
> Agents work in parallel and stream as they go. The synthesizer merges their
> output into one answer.

**[0:58 — live statistics]**
> Live cache pressure for every agent and every backend.

**[1:02 — chart]**
> Expand any agent for cache usage and tokens per second over time.

**[1:06 — shutdown]**
> And tear the whole swarm down just as fast — nothing left running.

**[1:09 — outro]**
> CofiSwarm. Eight patterns, your models, one machine.

---

## Recording notes

- **Room tone**: leave 0.5s of silence head and tail on each line so the cut
  breathes against the beat boundaries.
- **Do not read the on-screen captions verbatim.** The captions are shorter than
  the VO on purpose — reading them aloud makes both feel redundant. If a narrated
  cut is produced, consider rendering without captions:
  set every `caption` in `beats.json` to `""` and re-run overlay + render.
- **Numbers**: never state a tok/s or RAM figure in the VO. Those vary per
  machine and the on-screen value is whatever the take recorded; a spoken number
  that contradicts the picture reads as dishonest.
- **Muxing audio** once recorded:

  ```sh
  ffmpeg -i dist/hero.mp4 -i vo.wav \
    -c:v copy -c:a aac -b:a 160k -shortest dist/hero-narrated.mp4
  ```

  Keep `dist/hero.mp4` silent as the canonical hero asset — an autoplaying hero
  with an audio track is blocked by browsers and annoys people when it isn't.
