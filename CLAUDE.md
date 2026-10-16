# cofiswarmdev — Cofiswarm Desktop

Local-first multi-agent LLM workbench, sold as **Cofiswarm Desktop** and shipped as the npm
package **`@keepdevops/cofiswarm-desktop`** (bin: `cofiswarm-desktop` →
`ccc_scripts/bin/cofiswarm-desktop.mjs`). Targets a **single local PC**: Apple Silicon
macOS, or Linux x64/arm64. Intel macOS is unsupported — the CLI refuses to run.

**Product split.** This repo is **Cofiswarm Desktop**; the Go lineage in `~/cofiswarm/repos` is
**Cofiswarm Server**, a separate product. The rename is **customer-facing only**: package, CLI,
UI titles, docs, `legal/LICENSE-DESKTOP.md`. Internal identifiers keep the `matrix` name on
purpose — `MATRIX_*` env vars, `matrix_env.*`, `matrix.*` messages, `/opt/matrix`, `~/.matrix`.
Do not rename them: it is ~1,900 hits of churn and would collide with Go's `COFISWARM_*` names.

This is a **commercial, licensed product**, not just a repo. Treat `legal/`, `licensing/`,
and `licensing-server/` as production code.

## Do not confuse with the sibling lineages

| Path | Lineage | Target |
|---|---|---|
| `~/cofiswarmdev/` | this one, root `329dab9` | **single local PC — M3 / Linux** |
| `~/cofiswarm/repos/` | 44 standalone Go repos | networked, multi-host |
| `~/matrix-project/` | root `e69dd56` | unrelated third lineage |

Separate codebases with unrelated git roots — they do not merge. `cofiswarm-deploy/repos.json`
names this repo as the `monorepo` the Go components were extracted from; that is **provenance,
not a sync target**. A newer commit date on one lineage does not make another stale.

**They are not connected at runtime either** — see "No link to the Go lineage" below.

## Layout

```
ccc_code/cpp/       C++ coordinator + proxy source (cpp_core/)
ccc_config/         agents/, rosters/, model-catalog.json, coordinator.json, system_cluster.yaml
ccc_docker/         Dockerfiles (dev, metal, vllm-metal), pgvector/, production/
ccc_inf/            backends/ + orchestration/ (Python: lifecycle, rag/store.py)
ccc_scripts/        brewctl, bin/cofiswarm-desktop.mjs, build + launch scripts, bench/
ccc_test/           repo-level tests (launcher/) — node --test ccc_test/launcher/*.test.mjs
ccc_ui/             React app (src/, public/, splash/)
coordinator/ proxy/ built C++ services
licensing/ legal/ licensing-server/   license issue + verify + activation server
```

## Architecture & ports

```
React UI :3000 ──▶ proxy :3002 (C++) ──▶ coordinator :8000 (C++) ──▶ agent backends
                                          ├─ modes: flat · pipeline · cascade · router
                                          ├─ per-mode rosters · presets · circuit breaker
                                          └─ SSE streaming · conversation threads
orchestrate sidecar :3003        rag ingest :8001
```

Overridable via `MATRIX_UI_PORT`, `MATRIX_PROXY_PORT`, `MATRIX_COORDINATOR_PORT`,
`ORCH_SIDECAR_PORT`, `RAG_INGEST_PORT`, or `--port` / `--coordinator-port` / `--ui-port` /
`--orchestrate-port` / `--rag-port`.

**The C++ `coordinator` and `proxy` are live and central here.** In the `~/cofiswarm` Go
lineage the equivalents are archived — do not carry that judgement across. Extending them
in this repo is normal work.

## RAG is pgvector here — not sqlite-vec

Verified in code: `ccc_inf/orchestration/rag/store.py`, `ccc_code/cpp/yyyyy/cpp_core/src/rag_client.cpp`.
Zero `sqlite-vec` references in this repo. It runs as a **Docker container** (`ccc_docker/pgvector/`).

The `~/cofiswarm` Go lineage went serverless sqlite-vec and purged pgvector; **that migration
did not happen here.** Do not "fix" this repo to sqlite-vec.

RAG ops go through `brewctl rag`: `index` · `query` · `sources` · `delete` · `purge-files` · `health` · `export`.
`brewctl rag export <session> -o FILE` writes one swarm session's agent notes as Markdown (read-only)
for OpenHands to build from; see `docs/rag-history-only.md`.
Embedders are `hash` or `mlx` (**not** `nomic` — that is the Go lineage's embedder).
`brewctl rag index` additionally requires `RAG_ALLOW_FILE_INGEST=1`.

## Running it

`ccc_scripts/brewctl` is the local orchestrator. `brewctl.py` is a **symlink to it**,
not a second copy — the two were separate tracked files that drifted (the `.py` one lost
`reap` and the llama embedder), so edit `brewctl` and never resurrect a parallel file.

```bash
./ccc_scripts/brewctl up --no-index   # pgvector + sidecar + proxy + UI
./ccc_scripts/brewctl down
./ccc_scripts/brewctl check           # running llama-server processes
./ccc_scripts/brewctl agents          # roster + backend overrides
./ccc_scripts/brewctl shutdown        # stop UI, proxy, coordinator, workers
```

`up` and `launch` also take `--engine llama|vllm|mlx` / `--profile NAME`, so choosing the
engine no longer requires going through `cofiswarm-2-launch.sh`:

```bash
./ccc_scripts/brewctl up --engine llama --no-index
./ccc_scripts/brewctl up --engine vllm  --no-index
```

Both delegate to `build_swarm_config.main()` rather than reimplementing resolution, so the
ordering, the ambiguity error, the preserved `coordinator`/`ui`/`rag` sections and the
sticky `.default*` markers are identical to the `build_swarm_config.py --engine` path.
Selection runs **before anything spawns** — `run_launch()` POSTs `swarm-config.json` to
`/api/configure`, so a failed selection must return without starting rather than come up
on the previously-installed roster. With neither flag it is a no-op: a bare `brewctl up`
leaves `swarm-config.json` untouched, unlike the wrapper, which installs the recorded
default.

`ccc_scripts/cofiswarm-2-launch.sh` is the blessed wrapper — it checks conda, pins
`MATRIX_LLAMA_SERVER` (per-OS, see Gotchas), installs the roster profile (see below),
then runs `brewctl up --no-index`. It takes `--profile NAME` / `--list-profiles`; any
other flag is forwarded to `brewctl`.
`cofiswarm-3-down.sh` is its counterpart: `brewctl down`, stop the pgvector container
if Docker is present, then `brewctl check`.

Both wrappers, and the `run_shutdown()` they reach through `brewctl`, run on **macOS and
Linux**. Platform-specific steps are branched, not assumed: the launchd plist unload is
Darwin-only (on Linux there is no unit to stop), and port lookup falls back `lsof` → `ss`
→ `fuser` since lsof is standard on macOS but optional on a minimal Linux install.
`ccc_scripts/matrix-kill.sh` is the cross-platform blunt instrument for when `brewctl down`
itself cannot run — it pkills the stack and frees every port the services bind.

**`--no-index` is a privacy control, not an optimisation.** It keeps the repo from being
crawled so application source never leaks into the vector store. RAG is fed only by live
`/ingest-agent` (`agent://…`) and the sessions backfill. To index a directory, do it
deliberately: `./brewctl up --index-path DIR`.

Dev UI only: `npm start` (craco, :3000). C++ binaries: `npm run build:bin`.

**Dev builds what ships.** `build-dist.sh` is the reference build; `npm run build:bin`,
`build:bin:cmake` and `brewctl up`'s auto-rebuild produce the same binaries
(native MLX coordinator routes on — `MATRIX_MLX_NATIVE_COORD` defaults to 1)
into the same `dist/bin/`, which is where `brewctl` and `cofiswarm-desktop` both run
them from (`MATRIX_BIN_DIR` overrides for brewctl). The proxy respawns the
coordinator from its own directory, not the project root.

`npm publish` is deliberately blocked by `prepublishOnly`.

**Downloadable models live in `ccc_config/model-catalog.json`** — the one table
`models_hf.sh` (llama) and `vllm-models.sh` (vllm) read via `model_catalog.py`
(`--list`, `--model ID`, `--skip ID`). It is what *can* be fetched; what is on disk
is the proxy scan, `GET /api/models`, and the UI uses only that — there is no static
`models.json` fallback any more. `vram` holds measurements with their card and
context only; an empty list means unmeasured, not zero.

## Roster profiles

One GPU cannot hold every model at once, so **which models are resident is a deployment
choice, not a code change.** A profile is an alternative agent roster under
`ccc_config/rosters/<name>/`, same per-agent JSON schema as `ccc_config/agents/`.

```bash
python3 ccc_scripts/build_swarm_config.py --list                     # profiles, engines, default
python3 ccc_scripts/build_swarm_config.py --engine vllm              # stack-wide engine
python3 ccc_scripts/build_swarm_config.py --profile coding           # build only
python3 ccc_scripts/build_swarm_config.py --profile coding --activate
python3 ccc_scripts/build_swarm_config.py --set-default vllm
python3 ccc_scripts/build_swarm_config.py --stock                    # ignore default, use ccc_config/agents/
./ccc_scripts/cofiswarm-2-launch.sh --engine vllm                    # or --profile coding
```

Resolution order: explicit `--profile` → `--engine` → `--stock` → the name in
`ccc_config/rosters/.default` → `ccc_config/agents/`. A bare invocation that resolves
through the default marker **activates** it, otherwise the setting would do nothing.
`--profile` and `--engine` together is an error: a profile already fixes its engine.

**No default is shipped.** The `.default` / `.default-<engine>` markers are per-machine
state, gitignored, written only by `--set-default` or `--engine` on that box. They were
once tracked, which imposed the 3080 Ti's `balanced` roster on every checkout — including a
Mac that lacked its models, so every bare launch failed configure. On a fresh checkout a
bare `cofiswarm-2-launch.sh` leaves `swarm-config.json` untouched, a bare
`build_swarm_config.py` builds the stock `ccc_config/agents/`, `--engine vllm` resolves (one
vLLM profile) and `--engine llama` is the ambiguity error until you pick with `--profile`
or `--set-default`.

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
they simply do not fit a 12 GB card.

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

Profiles shipped for a 12 GB card, all measured on an RTX 3080 Ti:

| profile | shape | note |
|---|---|---|
| `vllm` | one vLLM server, all 13 agents | ~10.6 GB, best concurrency |
| `balanced` | Coder-7B + Phi-4-mini + 1B on GPU, 14B on CPU | keeps both quality tiers |
| `balanced-spec` | `balanced` + speculative decoding on the Coder-7B | **1.5-1.8x on code, 0.47x on prose**, +726 MB |
| `coding` | Coder-14B (4 coding + reasoner) + 1B | best single coding model |
| `reasoning` | R1-14B + 3B | fast reasoner, **no VRAM left for the RAG embedder** |

Per-engine and per-mode numbers for this card are in
[`docs/engine-and-mode-benchmarks.md`](docs/engine-and-mode-benchmarks.md),
reproducible with the `ccc_scripts/bench` harness (`python3 -m bench engine
--engine llama-gpu|llama-cpu|vllm`, `python3 -m bench modes`). It is stdlib-only
and refuses any non-loopback host, so it is safe on a disconnected box. Two
results that contradict the obvious guess: **Phi-4-mini prefills 18x slower than
the Coder-7B** (139 vs 2490 tok/s) while decoding 55% faster — prefill and decode
do not rank the same way, and it serves 7 of the 13 agents — and **`router1b` has
`parallel=1`**, so four concurrent requests serialise rather than batch (TTFT p50
0.021s → 1.210s), which is in the critical path of every routed request because
`foreman` on that port is the router classifier.

**`balanced-spec` is `balanced` with llama.cpp's native speculative decoding** on the
`coder7b` group, driven from `extra_args` — no code path of its own. Measured on the
RTX 3080 Ti against Coder-7B with `--spec-draft-n-max 8`.

**It is not a uniform speedup, and it can be a large slowdown.** The gain is
entirely a function of how predictable the output is to the 0.5B draft: accepted
draft tokens are nearly free, rejected ones are wasted verification. Same server,
same prompts, 256 `max_tokens`, median of 3 (`docs/benchmark-data.txt` §6):

| probe | `balanced` | `balanced-spec` | ratio |
|---|---|---|---|
| pure code (write a class) | 123.7 tok/s | **181.1** | **1.46x** |
| boilerplate (20 dataclasses) | 120.6 | **219.0** | **1.82x** |
| prose (no code, no lists) | 120.8 | **57.1** | **0.47x — 2.1x SLOWER** |

The baseline is flat at ~121 tok/s whatever the content, as it must be with no
speculation; only the `-spec` column moves. So an earlier "1.27x single-request"
reading was a code-shaped prompt, not a general result — on prose-leaning
workloads the profile is a **net loss** (short 0.52x, medium 0.94x, long 0.68x,
4-concurrent 0.92x).

**Which modes benefit is the opposite of the intuitive answer.** Measured end to end
through the coordinator at a fixed 6-agent roster, of which only `architect` and
`debugger` sit on the spec-enabled `coder7b` group (`docs/benchmark-data.txt`,
`coordinator modes` blocks), tok/s `balanced` → `balanced-spec`:

| mode | short | medium | long |
|---|---|---|---|
| `flat` | 126.6 → **190.3** | 136.9 → **229.5** | 127.8 → **186.8** |
| `cascade` | 148.7 → **174.0** | 163.9 → **220.9** | 162.8 → **199.1** |
| `pipeline` | 137.1 → 156.7 | 141.3 → 158.9 | 138.4 → **129.2** |
| `router` | 144.4 → **117.5** | 112.8 → 110.9 | 171.1 → **115.5** |

`flat` and `cascade` gain **most**, not least: both join on every agent, so making
the two coder agents finish sooner releases the barrier sooner. `pipeline` is
near-flat — its spec agents are 2 of 6 *sequential* stages, and each stage inherits
a growing prose context, which is where speculation loses. `router` is consistently
**worse**: it selects 1-2 agents, `foreman` and the Phi-4-mini agents gain nothing,
and the run still pays speculation overhead on prose-shaped output. An earlier note
here claimed the reverse (a `router` lever that "barely moves `flat`/`cascade`") on
saturated-batch reasoning; at this roster size the fan-out does not saturate the
card, so that argument does not apply.

On top of that: **+726 MB measured** on the `coder7b` group (5742 → 6468 MiB;
`balanced` totals 10.8 GB, `balanced-spec` 11.5 GB of 12), which is why it is a
separate profile rather than the default.

**What predicts the gain is the AGENT'S OUTPUT SHAPE, not the user's topic.** That
is why the mode numbers above improve on prose-leaning prompts: `architect`'s system
prompt mandates "ASCII UML diagrams, component relationships" and `debugger` emits
structured root-cause analysis, so both produce highly predictable text whatever
they are asked about. An agent whose system prompt calls for flowing prose will lose
on the same profile. Check `system_prompt`, not the question.

Re-measure with `python3 -m bench engine --engine llama-gpu --port 8086 --report FILE`
and `python3 -m bench modes --report FILE` under each profile rather than trusting a
single number — including these.

Three traps, all found the hard way:

- **`--spec-draft-model` alone does nothing.** `--spec-type` defaults to `none`, so the
  draft model loads, is never used, and throughput is byte-identical. `--spec-type
  draft-simple` is what activates it.
- **`--draft-max` / `--draft-min` were removed** from this llama.cpp build; the current
  names are `--spec-draft-n-max` / `--spec-draft-n-min`. Recipes copied from older docs
  fail here.
- **It is near-lossless, not bit-identical.** Batched draft verification takes a
  different numeric path than single-token decode, so a near-tie argmax can flip — a
  300-token generation matched baseline for 833 chars, then chose a synonym.

It requires `small/Qwen2.5-Coder-0.5B-Instruct-Q8_0.gguf` (`models_hf.sh` fetches it by
default); llama-server will not start without it. `build_swarm_config.py` expands
`${MATRIX_MODEL_DIR}` in `extra_args` as well as in `model`, so no absolute path is
committed. Not to be confused with the Python `speculative` orchestrate mode, which is
a different and unrelated thing (see `modes/speculative.py`).

**`context` means different things per backend.** For llama the server's `-c` is
`context * parallel` (`proxy_configure_spawn_args.h`); for vLLM `context` maps straight
to `--max-model-len` (`proxy_configure_spawn.cpp`). The vLLM profiles therefore drop
`gpu_layers` / `flash_attn` / `ctx_cap` / `parallel` rather than leave stale llama knobs.

**llama-server memory is sized from the machine at `/api/configure`** (`proxy_memory_budget*`,
`gguf_kv_shape`). KV bytes/token come from each GGUF's header (layers × KV heads × K+V
length × cache-type bytes). Pools: `ram` (total × 0.78, the UI's warn ratio; also Apple's
unified GPU) and, on Linux/NVIDIA, `vram` (total − 1 GiB) for GPU-offloaded groups; vLLM's
`gpu_mem_util` slice and MLX weights are reserved out of them. The roster's `-c` is
**shrunk, never grown**, by one shared factor when KV would not fit (floor 512/slot, step 256),
and the RAM left after weights and KV becomes each server's `--cache-ram` (cap 8192 MiB —
llama.cpp's default, which unset let four servers claim 32 GB of prompt cache on a 36 GB
Mac). One `[Budget]` line per group in `logs/proxy.log` says what it decided. Plans use
**total** memory, so they are deterministic; the diff re-plans the running roster the same
way, or every budgeted field would look changed and an identical reconfigure would respawn
everything. Anything unreadable leaves that group as the roster asks. `MATRIX_MEMORY_BUDGET=off`
disables it; an explicit `--cache-ram` in `extra_args` is kept and counted.

**A `--device none` in an agent's `extra_args` pins it to CPU, and `extra_args` merges
per SERVER GROUP.** `foreman` and `reasoner` carry one in the stock roster — a deliberate
workaround, since the full roster is 1.63x this card. But co-group a pinned agent with
unpinned ones and the whole group lands on CPU at ~5 tok/s while `--n-gpu-layers 99` is
still on the command line.

**On Apple Silicon the budget lifts that pin** (`proxy_cpu_pin.h`): with unified memory the
GPU and CPU share one pool, so `--device none` frees nothing and only runs slower. It is
removed and `gpu_layers` set to 99, with a `[Budget] … --device none lifted` line. Measured
on the M3 36 GB, same request: reasoner (R1-14B) 12.1 → 31.5 tok/s, foreman (1B) 147 → ~380;
the unpinned groups did not slow. Linux keeps the pin — there it guards VRAM.
`MATRIX_MEMORY_BUDGET=off` keeps it everywhere.

## The vLLM backend module

vLLM is an **optional, self-contained backend**. The C++ side already supports it —
`proxy_configure_spawn.cpp` branches per port group, `proxy_validate_vllm.cpp` validates,
`matrix_env.cpp` resolves the interpreter — so adding it required **no code changes**.

```bash
bash ccc_scripts/install-linux-vllm.sh          # conda env `matrix-vllm` (--check / --force)
bash ccc_scripts/vllm-models.sh --list          # known AWQ models
bash ccc_scripts/vllm-models.sh --model coder7b # -> $MATRIX_MODEL_DIR/vllm/
./ccc_scripts/cofiswarm-2-launch.sh --profile vllm
```

Isolation is total: conda env `matrix-vllm` — the backend env, distinct from the
`vllm-env` control plane despite the names; see Environment — weights under
`$MATRIX_MODEL_DIR/vllm/` (never the GGUF tree), roster in `ccc_config/rosters/vllm/`.
Delete all three and the stack is unchanged.

**The env NAME is load-bearing.** `matrix_env.cpp` probes
`~/{miniforge3,mambaforge,miniconda3,anaconda3}/envs/matrix-vllm/bin/python3` and
`/opt/conda/envs/matrix-vllm/bin/python3`, first hit wins. Name it anything else and the
proxy silently falls back to `/usr/bin/python3`, which has no vllm — surfacing much later
as an opaque spawn failure. `MATRIX_VLLM_PYTHON` overrides it.

**vLLM cannot read GGUF.** `proxy_validate_vllm.cpp` rejects a `.gguf` path and a bare
HuggingFace id outright; it wants a directory with `config.json` + safetensors + tokenizer.

**`VLLM_USE_FLASHINFER_SAMPLER=0` is exported by the launcher, deliberately.** FlashInfer
JIT-compiles its sampling kernel at engine start with whatever `nvcc` is on PATH; when the
system toolkit is older than torch's CUDA (here nvcc 12.0 vs torch cu130) that build fails
on its bundled CCCL headers and the engine aborts with `EngineCore failed to start` —
which reads like an OOM and is not. Unset it once the toolkit matches.

vLLM claims its `--gpu-memory-utilization` slice of **total** VRAM up front, so it cannot
share a 12 GB card with llama servers. The `vllm` profile is one model for all 13 agents
at `gmu 0.86`, which leaves the bge embedder its ~454 MiB so RAG keeps working.

## Environment

Conda env **`vllm-env`** (`environment.yml`, python 3.11, mlx-lm via pip on Apple Silicon;
`environment-linux.yml` drops that pip block). This env is *required* here — and on macOS
it sets `CC=/opt/homebrew/opt/llvm/bin/clang`, which **breaks the Go builds in
`~/cofiswarm`**. Deactivate it before working in that lineage.

**`vllm-env` is the control plane, NOT the vLLM backend.** It holds `brewctl`, the
`orchestration` package, the RAG sidecar and pytest, and it is required whichever engine
you serve with — llama, vLLM or MLX. The vLLM *engine* lives in a separate env,
**`matrix-vllm`**, which is what actually carries the vllm wheels. Two similar names,
opposite meanings; they coexist deliberately.

The classic failure is activating `matrix-vllm` and running `./brewctl up` directly:
`brewctl`'s `#!/usr/bin/env python3` resolves into that env, which has no `structlog`, and
you get an import traceback rather than a diagnosis. `cofiswarm-2-launch.sh` catches this
via `cofiswarm-check-conda.sh` (exact `CONDA_DEFAULT_ENV` match); calling `brewctl`
straight bypasses the guard. `conda activate vllm-env` first.

The env was called `mlx-env` until Aug 2026 — a macOS-era name that described nothing
installed on a Linux/CUDA box. `matrix_env.cpp` still probes the old names first when
resolving the *MLX* interpreter (`matrix-mlx` → `mlx-env` → `mlx` → `vllm-env`), so an
existing pre-rename install keeps working.

## Licensing — enforcement removed

The runtime **no longer enforces a licence**. `resolveLicense()` is gone from
`bin/cofiswarm-desktop.mjs`, the stack starts unconditionally, and `cofiswarm-desktop activate` is a
no-op that says so. The *terms* in `legal/` are unchanged — this is still
proprietary software; only the technical gate went away.

The signing/verification tooling is still present and functional, so do not
delete it casually: `bin/license.mjs` is the **single verify implementation**,
imported by `licensing/license.mjs`, `licensing/issue.mjs`, and
`licensing-server/smoke.mjs`.

**Bind host no longer comes from the licence.** It is `127.0.0.1` in both paths —
`cofiswarm-desktop.mjs` defaults to it, and `ccc_scripts/matrix-env.sh` (which `brewctl`
sources) exports it. Neither the proxy nor the coordinator has any auth in front
of it, so `0.0.0.0` is an explicit `MATRIX_BIND_HOST` opt-in. A "why can't
anything reach it from another machine" report is usually this, working correctly.

**The binary's own default is the opposite.** `proxy.cpp` falls back to `0.0.0.0`
when `MATRIX_BIND_HOST` is unset, so running `./proxy` directly — bypassing both
`brewctl` and `cofiswarm-desktop` — publishes an unauthenticated proxy on every
interface. Export `MATRIX_BIND_HOST=127.0.0.1` for any ad-hoc launch. Bare `./proxy`
also defaults `MATRIX_LLAMA_SERVER` to `/usr/local/bin/llama-server`, which exists on
neither supported OS layout.

## No link to the Go lineage

This repo and `~/cofiswarm/repos` are **separate products** (Cofiswarm Desktop and
Cofiswarm Server) and are deliberately disconnected. Do not reconnect them.

- The CLI runs **only this repo's stack**, in the foreground; Ctrl-C stops it. The Sprint 14
  delegation to `cofiswarm-deploy/scripts/stack-up.sh` — the `up`/`down` subcommands,
  `--legacy`, `MATRIX_LEGACY`, `COFISWARM_CUTOVER`, `COFISWARM_REPOS_ROOT` — was removed on
  2026-10-02. Positional arguments now fail with "unknown argument".
- `scaffold-all-repos.sh` (the generator for the Go repos) was removed from here.
- The cutover/migration history docs that described the bridge were removed on 2026-10-14.

Some Go-side release gates in `cofiswarm-deploy/test/scripts/` may still read
`$HOME/cofiswarmdev` or expect tag `v1.1.0-migration`; those are fixed in the Go repos, not here.

## Gotchas

- **`MATRIX_LLAMA_SERVER` is resolved per-OS from `uname -s`, in two places**:
  `cofiswarm-2-launch.sh` (which exits 1 on an unsupported OS) and, as a `:-` fallback,
  `matrix-env.sh` — so `brewctl up --engine llama` works without the wrapper instead of
  falling through to the proxy's `/usr/local/bin/llama-server` default, which exists on
  neither supported layout. `matrix-env.sh` is *sourced*, so an unrecognised OS is left
  unset there rather than exiting the caller's shell. `matrix-env.sh` likewise carries
  `VLLM_USE_FLASHINFER_SAMPLER=0` for the same reason. The paths:
  - **macOS** → `/Users/Shared/llama/llama.cpp-master/build/bin/llama-server`. Do *not*
    use `/Users/Shared/llama/llama-server` (Apr 2026) — it has a dangling `@rpath` to
    `llama.cpp/build/bin/libmtmd.0.dylib` and crashes on load; the `llama.cpp-master`
    build ships its dylibs alongside the binary.
  - **Linux** → `${MATRIX_PREFIX:-/opt/matrix}/llama.cpp/build/bin/llama-server`, the path
    `install-linux-tree.sh` builds and writes into the profile.
  - Any other `uname -s` exits 1. A preset `MATRIX_LLAMA_SERVER` wins, and so does
    `matrix-env.local.sh` (gitignored, sourced later by `brewctl`) — that is where a
    non-default build belongs. A missing binary only warns: the UI and proxy come up
    without it, and only the model-serving agents fail.
- `cofiswarm-desktop` exits 1 if `dist/bin/proxy` or `dist/bin/coordinator` are missing — run `npm run build:bin`.
  Binaries at the repo root (`./proxy`, `./coordinator`) are from the old dev layout and are no longer used.
- There is no `Makefile`; build/test logic is in `ccc_scripts/`. Do not look for `make test` here.
- **No ZeroMQ.** The Sprint 60 bus (`zmq-bridge`, `observer`, `zmq_broker`, `MATRIX_ZMQ_*`)
  was removed on 2026-10-14; streaming is HTTP/SSE only. Do not reintroduce it.
- **Backend ids are `llama` · `mlx` · `vllm` (+ `docker`, `docker-vllm`) — never
  `llamacpp`.** `/api/configure` now **rejects an unknown or wrong-typed backend with
  HTTP 400** and a `[Configure] REJECTED:` line, before anything spawns
  (`proxy_configure_ports_build.cpp`). It did not always: spawn's final `else` is the
  llama branch, so an unrecognised id started a llama server and *looked* correct while
  every explicit `backend == "llama"` test missed it — wrong health-probe branch,
  unclassified KV-pressure metrics, no 5 s stagger between llama servers. The UI shipped
  `llamacpp` on exactly that silent path. A present-but-non-string `backend`/`engine`
  (`"backend": 7`) is likewise rejected rather than treated as absent, which used to make
  it fall through to the filename-extension default and spawn. The spawn fallthrough now
  prints `[Configure] BUG:` if a non-llama backend ever reaches it. `normalizeBackend()`
  in `coordinatorData.js` maps the legacy spellings on the UI side, so saved graphs
  migrate instead of 400-ing.
- **Built-in modes never run as graphs.** `flat`/`pipeline`/`cascade`/`router` reject
  `edges`/`rounds` on `PUT /api/modes/<m>/agents` (HTTP 400; `edges:null` still clears),
  and edges left on one by an older `swarm-config.json` are ignored at dispatch with an
  `⚠️ ignoring N saved edges` line. A drawn topology runs as its own graph mode — a
  named `/api/graphs` preset, or the scratch `graph-<pattern>` the UI saves on Launch.
  `/api/modes` reports `kind: builtin|graph` and `base_mode`. Before this, the UI
  stamped the Fan-out card's edges onto `flat`, which then ran as a 3-layer DAG.
  Every wizard card except Swarm draws default edges, so those cards launch as
  `graph-<pattern>` (e.g. Router runs as a DAG, not the classifier) — pick Swarm or
  clear the edges to run a built-in mode.
- **An agent with no backend defaults to `llama`** (`DEFAULT_BACKEND`). It used to default
  to `mlx`, which is Apple-Silicon-only — on a Linux/CUDA host every backend-less agent
  became an MLX agent that could never start.
- **`brewctl check` only lists `llama-server`** (`lifecycle/check.py`). A running vLLM or
  MLX engine does not appear, so "0 processes running" is not proof the GPU is free —
  confirm with `nvidia-smi` before concluding a model is down.
- **The engine kill-list lives in `lifecycle/reap.py` as `SERVER_PATTERNS`, and
  `shutdown.py` derives from it.** Add a new backend there and `brewctl down`, `shutdown`
  and `reap` all pick it up. They were once two hand-maintained lists that drifted: vLLM
  was added to `reap` only, so `brewctl down` left an engine holding the entire 12 GB card
  and the next launch could not allocate. Kills stay ownership-gated
  (`lifecycle/_owned.py`, `proxy_reap.h`, `matrix-kill.sh` listener-only plus the owner
  marker): a pattern nominates candidates, and only this stack's processes are signalled.
  The retitled `VLLM::` worker has no owner marker, so it is named explicitly. Do not go
  back to a blanket `pkill` by engine name or port.
- 250–300 LOC per file; no silent failures — every error path logs explicitly.
