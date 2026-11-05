# Roster profiles and engines

Split out of the root `CLAUDE.md`, which holds the rules that apply everywhere. It lives in `docs/` because `stage-dist.sh` copies all of `ccc_config/` into the shipped package. The memory budget is in `ccc_code/cpp/CLAUDE.md`.

## Roster profiles

One GPU cannot hold every model at once, so **which models are resident is a deployment
choice, not a code change.** **Each agent exists once**, in `ccc_config/agents/<name>.json`:
identity (`name`, `system_prompt`, `description`, `tags`, `max_tokens`, …) plus its stock
placement. A profile in `ccc_config/rosters/<name>/` holds a file **only for agents it places
differently**, containing **placement fields only** (`model`, `backend`, `port`, `context`,
`gpu_layers`, `extra_args`, …). That file replaces the agent's stock placement as a whole —
never field by field, so a stock `--device none` cannot leak into a vLLM profile. The merge
is `swarm_profiles.roster_agents()`, the only place it happens; a profile file that restates
an identity field, or names an agent missing from `ccc_config/agents/`, is a hard error. To
change a prompt, edit `ccc_config/agents/` — once.

```bash
python3 ccc_scripts/build_swarm_config.py --list                     # profiles, engines, default
python3 ccc_scripts/build_swarm_config.py --engine vllm              # stack-wide engine
python3 ccc_scripts/build_swarm_config.py --profile NAME             # build only
python3 ccc_scripts/build_swarm_config.py --profile NAME --activate
python3 ccc_scripts/build_swarm_config.py --set-default NAME
python3 ccc_scripts/build_swarm_config.py --stock                    # ignore default, use ccc_config/agents/
./ccc_scripts/cofiswarm-2-launch.sh --profile NAME                   # or --engine vllm
```

Resolution order: explicit `--profile` → `--engine` → `--stock` → the name in
`ccc_config/rosters/.default` → `ccc_config/agents/`. A bare invocation that resolves
through the default marker **activates** it, otherwise the setting would do nothing.
`--profile` and `--engine` together is an error: a profile already fixes its engine.

**No default is shipped.** The `.default` / `.default-<engine>` markers are per-machine
state, gitignored, written only by `--set-default` or `--engine` on that box. They were
once tracked, which imposed one machine's roster on every checkout — including a
Mac that lacked its models, so every bare launch failed configure. On a fresh checkout a
bare `cofiswarm-2-launch.sh` leaves `swarm-config.json` untouched and a bare
`build_swarm_config.py` builds the stock `ccc_config/agents/`.

**No profiles are shipped either.** The five that were (`vllm`, `balanced`, `balanced-spec`,
`coding`, `reasoning`) were each tuned for one specific GPU, and were removed on 2026-10-16
together with their benchmark records. The proxy now sizes whatever roster runs to the
machine it is on (see the memory budget below), so the stock roster is the default
everywhere. `--engine X` with no profile using X is a clear error ("no roster profile uses
the X engine"). How to write a profile: `ccc_config/rosters/README.md`.

### Engine selection is stack-wide, not per agent

**The engines cannot share a GPU.** vLLM claims its `--gpu-memory-utilization` slice of
*total* VRAM up front; llama.cpp offloads into whatever is left. So on a single card the
engine is a property of the whole stack, which is why it is modelled at the profile layer
(`ccc_scripts/swarm_profiles.py`) rather than per agent.

A profile's engine is **derived from its agents**, never stored as a separate label that
could drift from the roster it claims to describe. `--engine X` resolves to the profile
recorded in `.default-X`, else the sole profile using X; **ambiguity is an error**, not a
guess — silently picking one of three llama rosters would change which models load.
`--engine` is sticky: it rewrites `.default` and `.default-<engine>` so the next bare
launch keeps the choice.

Mixed-engine rosters are still supported and tested (`ccc_ui/src/components/mixedEngines.test.js`
covers engine-segregated port groups, per-engine KV accounting, 200-case stress runs) —
they need more VRAM than one card has unless the card is large.

### UI: the Stack engine selector

`ConfigureAgents` renders `StackEngineSelect` above the roster: a segmented
llama.cpp / vLLM / MLX control that bulk-applies to every agent. It reports **"Mixed"**
honestly rather than rewriting a deliberately mixed roster, and per-agent override stays
in `EditAgentModal`. Switching **does not clear model assignments** on purpose — models
are per-engine (vLLM needs safetensors, llama.cpp needs GGUF), so discarding the
operator's choices silently would be worse than telling them to re-check.

**Activation swaps `agents[]` only and preserves `coordinator`/`ui`/`rag`.** The live
`swarm-config.json` accumulates modes and presets saved at runtime — its coordinator
block is ~13 KB against the ~0.9 KB `ccc_config/coordinator.json` generates. Overwriting
it wholesale would silently delete every saved mode and preset.
A **stock** build (bare, or `--stock`) goes through the same `activate()` — it once
rewrote the whole file from `coordinator.json` and did exactly that.

The roster directories are tracked. **`./swarm-config.json` is the only assembled file**
(gitignored): `--profile X` alone builds and validates without writing, `--activate`
writes it there, and nothing is mirrored into `ccc_ui/public/`. The UI reads the roster
from the proxy (`/api/swarm-config`) with no static fallback — proxy down means "offline",
not a stale snapshot. Sizing is the live
memory map (`GET /api/memory`), not a 12/16/32 GB config file.

`ccc_scripts/bench` still measures engines and modes on the current box (`python3 -m bench
engine --engine llama-gpu|llama-cpu|vllm`, `python3 -m bench modes`). It is stdlib-only and
refuses any non-loopback host, so it is safe on a disconnected box. Re-measure on the machine
in question rather than trusting another machine's numbers.

**Speculative decoding** is llama.cpp-native, driven from an agent's `extra_args` — no code
path of its own. It is not a uniform speedup: it is fast on predictable output (code,
boilerplate) and can be several times *slower* on prose, and what predicts that is the
**agent's output shape** (its `system_prompt`), not the user's topic. Three traps:

- **`--spec-draft-model` alone does nothing.** `--spec-type` defaults to `none`, so the
  draft model loads, is never used, and throughput is byte-identical. `--spec-type
  draft-simple` is what activates it.
- **`--draft-max` / `--draft-min` were removed** from this llama.cpp build; the current
  names are `--spec-draft-n-max` / `--spec-draft-n-min`. Recipes copied from older docs
  fail here.
- **It is near-lossless, not bit-identical.** Batched draft verification takes a
  different numeric path than single-token decode, so a near-tie argmax can flip.

The draft model (`qwen2.5-coder-0.5b` in the catalogue) is not a default download any more;
fetch it with `models_hf.sh --model qwen2.5-coder-0.5b`. `build_swarm_config.py` expands
`${MATRIX_MODEL_DIR}` in `extra_args` as well as in `model`, so no absolute path is
committed. Not to be confused with the Python `speculative` orchestrate mode, which is
a different and unrelated thing (see `modes/speculative.py`).

**`context` means different things per backend.** For llama the server's `-c` is
`context * parallel` (`proxy_configure_spawn_args.h`); for vLLM `context` maps straight
to `--max-model-len` (`proxy_configure_spawn.cpp`). A vLLM placement therefore drops
`gpu_layers` / `flash_attn` / `ctx_cap` / `parallel` rather than leave stale llama knobs.
