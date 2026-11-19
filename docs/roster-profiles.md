# Roster profiles and engines

Keep this file out of `DATA/config/`: `stage-dist.sh` copies that whole directory into the shipped package.
The memory budget is in `COMPUTE/cpp/CLAUDE.md`.

## Roster profiles

One GPU cannot hold every model at once, so which models are resident is a deployment choice, not a code change.

- **Each agent exists once**, in `DATA/config/agents/<name>.json`: identity (`name`, `system_prompt_file`,
  `description`, `tags`, `max_tokens`, …) plus its stock placement.
- **The system prompt is Markdown**, in `DATA/config/agents/<name>.md`, named by `"system_prompt_file"`. The
  file is the prompt verbatim (one trailing newline is dropped). To change a prompt, edit the `.md` file. The
  loaders (`cari_store.AgentsRepo`, Python and C++) inline it as `system_prompt`, so `swarm-config.json` and
  the UI see the same shape as before. An inline `system_prompt` still works; naming both is an error.
- **A profile overrides placement only.** `DATA/config/rosters/<name>/` holds a file only for agents it places
  differently, with placement fields only (`model`, `backend`, `port`, `context`, `gpu_layers`, `extra_args`, …).
- **That file replaces the stock placement as a whole**, never field by field, so a stock `--device none`
  cannot leak into a vLLM profile.
- **The merge happens only in `swarm_profiles.roster_agents()`.** A profile file that restates an identity
  field, or names an agent missing from `DATA/config/agents/`, is a hard error.

```bash
python3 ccc_scripts/build_swarm_config.py --list                     # profiles, engines, default
python3 ccc_scripts/build_swarm_config.py --engine vllm              # stack-wide engine
python3 ccc_scripts/build_swarm_config.py --profile NAME             # build only
python3 ccc_scripts/build_swarm_config.py --profile NAME --activate
python3 ccc_scripts/build_swarm_config.py --set-default NAME
python3 ccc_scripts/build_swarm_config.py --stock                    # ignore default, use DATA/config/agents/
./ccc_scripts/cofiswarm-2-launch.sh --profile NAME                   # or --engine vllm
```

Resolution order: `--profile` → `--engine` → `--stock` → the name in `DATA/config/rosters/.default` →
`DATA/config/agents/`. A bare invocation that resolves through the default marker activates it. `--profile`
and `--engine` together is an error, because a profile already fixes its engine.

**No default is shipped.** The `.default` / `.default-<engine>` markers are per-machine state, gitignored, and
written only by `--set-default` or `--engine`. Do not track them: that once imposed one machine's roster on
every checkout, and bare launches failed configure on a Mac without its models. On a fresh checkout, a bare
`cofiswarm-2-launch.sh` leaves `swarm-config.json` untouched and a bare `build_swarm_config.py` builds the stock
`DATA/config/agents/`.

**No profiles are shipped either.** The old ones were each tuned for one GPU. The proxy now sizes any roster to
its machine, so the stock roster is the default everywhere. `--engine X` with no profile using X is a clear
error ("no roster profile uses the X engine"). To write a profile, see `DATA/config/rosters/README.md`.

## Engine selection is stack-wide, not per agent

**The engines cannot share a GPU.** vLLM claims its `--gpu-memory-utilization` slice of total VRAM up front, and
llama.cpp offloads into whatever is left. On a single card the engine belongs to the whole stack, so it is
modelled at the profile layer (`ccc_scripts/swarm_profiles.py`).

- A profile's engine is derived from its agents, never stored as a label that could drift.
- `--engine X` resolves to the profile in `.default-X`, else the sole profile using X. Ambiguity is an error,
  because picking one of several llama rosters would silently change which models load.
- `--engine` is sticky: it rewrites `.default` and `.default-<engine>`, so the next bare launch keeps the choice.
- Mixed-engine rosters are still supported and tested (`TESTS/presentation/components/mixedEngines.test.js`, local-only, covers
  engine-segregated port groups, per-engine KV accounting and 200-case stress runs). They need more VRAM than
  one card has unless the card is large.

## UI: the Stack engine selector

`ConfigureAgents` renders `StackEngineSelect` above the roster, a llama.cpp / vLLM / MLX control that applies to
every agent. Per-agent override stays in `EditAgentModal`.

- It reports "Mixed" rather than rewriting a deliberately mixed roster.
- Switching does not clear model assignments, on purpose. Models are per-engine (vLLM needs safetensors,
  llama.cpp needs GGUF), and silently discarding the operator's choices would be worse than telling them to
  re-check.

## swarm-config.json

- **Activation swaps `agents[]` only and preserves `coordinator`/`ui`/`rag`.** The live file accumulates modes
  and presets saved at runtime (~13 KB of coordinator block against the ~0.9 KB `DATA/config/coordinator.json`
  generates), so overwriting it would delete them. Stock builds (bare or `--stock`) go through the same
  `activate()`.
- **`./swarm-config.json` is the only assembled file** (gitignored); roster directories are tracked. `--profile
  X` alone builds and validates without writing, and `--activate` writes it. Nothing is mirrored into
  `UI/public/`.
- The UI reads the roster from the proxy (`/api/swarm-config`) with no static fallback, so proxy down means
  "offline", not a stale snapshot. Sizing is the live memory map (`GET /api/memory`), not a 12/16/32 GB config
  file.

## Measuring

`ccc_scripts/bench` measures engines and modes on the current box: `python3 -m bench engine --engine
llama-gpu|llama-cpu|vllm` and `python3 -m bench modes`. It is stdlib-only and refuses any non-loopback host, so
it is safe on a disconnected box. Re-measure on the machine in question rather than trusting another machine's
numbers.

## Speculative decoding

It is llama.cpp-native and driven from an agent's `extra_args`, with no code path of its own. It is fast on
predictable output (code, boilerplate) and can be several times slower on prose. The agent's output shape (its
`system_prompt`) predicts which, not the user's topic.

- **`--spec-draft-model` alone does nothing.** `--spec-type` defaults to `none`, so the draft model loads and is
  never used. `--spec-type draft-simple` activates it.
- **`--draft-max` / `--draft-min` were removed** from this llama.cpp build. Use `--spec-draft-n-max` /
  `--spec-draft-n-min`.
- **It is near-lossless, not bit-identical.** Batched draft verification takes a different numeric path than
  single-token decode, so a near-tie argmax can flip.
- The draft model is not a default download. Fetch it with `models_hf.sh --model qwen2.5-coder-0.5b`.
- `build_swarm_config.py` expands `${MATRIX_MODEL_DIR}` in `extra_args` as well as in `model`, so never commit an
  absolute path.
- The Python `speculative` orchestrate mode (`modes/speculative.py`) is unrelated.

## `context` differs per backend

For llama the server's `-c` is `context * parallel` (`proxy_configure_spawn_args.h`). For vLLM `context` maps
straight to `--max-model-len` (`proxy_configure_spawn.cpp`). A vLLM placement therefore drops `gpu_layers` /
`flash_attn` / `ctx_cap` / `parallel` rather than leave stale llama knobs.
