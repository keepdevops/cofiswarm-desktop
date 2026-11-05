# ccc_scripts

Split out of the root `CLAUDE.md`, which holds the rules that apply everywhere. "See Gotchas" below means "llama.cpp binary" here. Roster and engine rules are in `docs/roster-profiles.md`.

## Running it

`ccc_scripts/brewctl` is the local orchestrator. `brewctl.py` is a **symlink to it**,
not a second copy — the two were separate tracked files that drifted (the `.py` one lost
`reap` and the llama embedder), so edit `brewctl` and never resurrect a parallel file. Its argparse
declarations live in `brewctl_args.py` and the roster/agents helpers in `brewctl_stack.py`
(split for size); the command handlers stay in `brewctl`, where tests patch them.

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


Dev UI only: `npm start` (Vite, :3000 or `MATRIX_UI_PORT`). C++ binaries: `npm run build:bin`.
The UI toolchain is Vite + Vitest + Oxlint (`vite.config.mjs`, `.oxlintrc.json`); `build-dist.sh` runs the
lint as an explicit gate because Vite does not lint. Oxlint skips gitignored files, so the local-only
tests are not linted in place.

**Dev builds what ships.** `build-dist.sh` is the reference build; `npm run build:bin`,
`build:bin:cmake` and `brewctl up`'s auto-rebuild produce the same binaries
(native MLX coordinator routes on — `MATRIX_MLX_NATIVE_COORD` defaults to 1)
into the same `dist/bin/`, which is where `brewctl` and `cofiswarm-desktop` both run
them from (`MATRIX_BIN_DIR` overrides for brewctl). The proxy respawns the
coordinator from its own directory, not the project root.

**The distributable is clean and repeatable.** `build-dist.sh` wipes `dist/`, builds the UI,
runs `build-dist-bin.sh` (clean CMake rebuild, `--bash-build` for the shell build;
`SOURCE_DATE_EPOCH` = commit time, so binaries are byte-identical per commit), stages,
writes `BUILD_INFO.json` + `SHA256SUMS`, and gates on `verify-dist.sh` (no tests, maps,
`.default*` markers, host paths or absolute dylib links). Homebrew dylibs are bundled into
`dist/bin/lib` by `bundle_native_libs.sh` (`@rpath`), so dist runs on a Mac without Homebrew.
`dist/config/default.json` is a fresh `build_swarm_config.py --stock --output` — never the
live `swarm-config.json` with its saved modes/presets. Tarballs refuse a dirty tree
(`--allow-dirty` overrides).


**Downloadable models live in `ccc_config/model-catalog.json`** — the one table
`models_hf.sh` (llama) and `vllm-models.sh` (vllm) read via `model_catalog.py`
(`--list`, `--model ID`, `--skip ID`). It is what *can* be fetched; what is on disk
is the proxy scan, `GET /api/models`, and the UI uses only that — there is no static
`models.json` fallback any more. `vram` holds measurements with their card and
context only; an empty list means unmeasured, not zero.

## The vLLM backend module

vLLM is an **optional, self-contained backend**. The C++ side already supports it —
`proxy_configure_spawn.cpp` branches per port group, `proxy_validate_vllm.cpp` validates,
`matrix_env.cpp` resolves the interpreter — so adding it required **no code changes**.

```bash
bash ccc_scripts/install-linux-vllm.sh          # conda env `matrix-vllm` (--check / --force)
bash ccc_scripts/vllm-models.sh --list          # known AWQ models
bash ccc_scripts/vllm-models.sh --model coder7b # -> $MATRIX_MODEL_DIR/vllm/
./ccc_scripts/cofiswarm-2-launch.sh --profile NAME   # a vLLM profile you create
```

Isolation is total: conda env `matrix-vllm` — the backend env, distinct from the
`vllm-env` control plane despite the names; see Environment — weights under
`$MATRIX_MODEL_DIR/vllm/` (never the GGUF tree), and a roster profile of your own
(`ccc_config/rosters/README.md` has a vLLM placement example). Delete all three and the
stack is unchanged. No vLLM profile is shipped; the UI's Stack engine selector can also
switch a roster to vLLM.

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
share a GPU with llama servers. Leave the RAG embedder room under `gpu_mem_util` (it
needs ~0.5 GB of VRAM) or RAG stops working.

## Environment failure notes

The classic failure is activating `matrix-vllm` and running `./brewctl up` directly:
`brewctl`'s `#!/usr/bin/env python3` resolves into that env, which has no `structlog`, and
you used to get an import traceback rather than a diagnosis. `cofiswarm-2-launch.sh` catches
this via `cofiswarm-check-conda.sh` (exact `CONDA_DEFAULT_ENV` match), and `brewctl` itself
now checks its packages before importing anything (`brewctl_preflight.py`): it names what is
missing, the interpreter, and `conda activate vllm-env`, and exits 2. Patching one import
only moves the crash to the next (`structlog`, then `prometheus_client`, then `asyncpg`).

The env was called `mlx-env` until Aug 2026 — a macOS-era name that described nothing
installed on a Linux/CUDA box. `matrix_env.cpp` still probes the old names first when
resolving the *MLX* interpreter (`matrix-mlx` → `mlx-env` → `mlx` → `vllm-env`), so an
existing pre-rename install keeps working.

## What was removed with the Go link

- The CLI runs **only this repo's stack**, in the foreground; Ctrl-C stops it. The Sprint 14
  delegation to `cofiswarm-deploy/scripts/stack-up.sh` — the `up`/`down` subcommands,
  `--legacy`, `MATRIX_LEGACY`, `COFISWARM_CUTOVER`, `COFISWARM_REPOS_ROOT` — was removed on
  2026-10-02. Positional arguments now fail with "unknown argument".
- `scaffold-all-repos.sh` (the generator for the Go repos) was removed from here.
- The cutover/migration history docs that described the bridge were removed on 2026-10-14.

Some Go-side release gates in `cofiswarm-deploy/test/scripts/` may still read
`$HOME/cofiswarmdev` or expect tag `v1.1.0-migration`; those are fixed in the Go repos, not here.

## llama.cpp binary

- **`MATRIX_LLAMA_SERVER` defaults to `${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp/build/bin/llama-server`
  on every OS**, via `llama-bin.sh`, in two places: `cofiswarm-2-launch.sh` (which exits 1
  on an OS other than Darwin/Linux) and, as a fallback, `matrix-env.sh` — so `brewctl up
  --engine llama` works without the wrapper instead of falling through to the proxy's
  `/usr/local/bin/llama-server` default. `matrix-env.sh` likewise carries
  `VLLM_USE_FLASHINFER_SAMPLER=0` for the same reason. A preset `MATRIX_LLAMA_SERVER` wins,
  and so does `matrix-env.local.sh` (gitignored, sourced later by `brewctl`) — that is where
  a non-default build belongs. A missing binary only warns: the UI and proxy come up
  without it, and only the model-serving agents fail.
  - **Build llama.cpp static** (`-DBUILD_SHARED_LIBS=OFF`, in `install-linux-llama.sh`,
    `llama.sh`, `build-llama-cuda.sh`). A *shared* build links libllama/libggml through an
    absolute build-tree RPATH / `LC_RPATH`, so moving or copying the tree breaks it unless a
    symlink stays at the old path. All three build the commit pinned in
    `ccc_scripts/llama-patches/llama-ref` with the patches beside it applied
    (`llama-pin.sh`); upgrading llama.cpp means moving that pin, not pulling. The static binary carries its libraries
    (Metal and CUDA alike) and runs from anywhere. `migrate-opt-prefix.sh` moves an old
    `/opt/matrix` tree and rewrites a shared build's path to `$ORIGIN` / `@loader_path`
    (patchelf; install_name_tool + codesign), leaving a symlink only if it cannot.
    Do *not* use `/Users/Shared/llama/llama-server` (Apr 2026) — a dangling `@rpath`
    to `libmtmd.0.dylib`; it crashes on load.
