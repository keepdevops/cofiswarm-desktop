# ccc_scripts

Build, launch and stop scripts. Rosters and engines: `docs/roster-profiles.md`.

## Commands

```bash
./ccc_scripts/brewctl up --no-index            # pgvector + sidecar + proxy + UI
./ccc_scripts/brewctl up --engine llama --no-index   # or vllm, mlx; or --profile NAME
./ccc_scripts/brewctl down
./ccc_scripts/brewctl check                    # running llama-server processes
./ccc_scripts/brewctl agents                   # roster + backend overrides
./ccc_scripts/brewctl shutdown                 # stop UI, proxy, coordinator, workers
npm start                                      # dev UI only (Vite, :3000 or MATRIX_UI_PORT)
npm run build:bin                              # C++ binaries
```

## brewctl

- Edit `brewctl` only. `brewctl.py` is a symlink to it. Never bring back a separate file: the two once
  drifted and the `.py` lost `reap` and the llama embedder.
- Argparse is in `brewctl_args.py` and roster/agents helpers are in `brewctl_stack.py`. Command handlers
  stay in `brewctl`, where tests patch them.
- `up` and `launch` with `--engine` or `--profile` call `build_swarm_config.main()`, so resolution, the
  ambiguity error, the preserved `coordinator`/`ui`/`rag` sections and the sticky `.default*` markers match
  `build_swarm_config.py --engine`.
- Selection runs before anything spawns. `run_launch()` POSTs `swarm-config.json` to `/api/configure`, so a
  failed selection must return without starting, not come up on the previous roster.
- A bare `brewctl up` leaves `swarm-config.json` untouched. The wrapper installs the recorded default.

## Wrappers

- `cofiswarm-2-launch.sh` is the blessed launcher. It checks conda, pins `MATRIX_LLAMA_SERVER`, installs the
  roster profile, then runs `brewctl up --no-index`. It takes `--profile NAME` / `--list-profiles` and
  forwards any other flag to `brewctl`.
- `cofiswarm-3-down.sh` runs `brewctl down`, stops the pgvector container if Docker is present, then runs
  `brewctl check`.
- `matrix-kill.sh` is the cross-platform blunt instrument for when `brewctl down` cannot run. It stops the
  stack and frees every port the services bind.
- The wrappers and `run_shutdown()` run on macOS and Linux, so branch platform steps instead of assuming
  them. Port lookup falls back `lsof` → `ss` → `fuser`, because
  lsof is optional on a minimal Linux install.

## Build and dist

- The UI toolchain is Vite + Vitest + Oxlint (`vite.config.mjs`, `.oxlintrc.json`). Vite does not lint, so
  `build-dist.sh` runs the lint as an explicit gate. Oxlint skips gitignored files, so local-only tests are
  not linted in place.
- Dev builds what ships. `build-dist.sh` is the reference build. `npm run build:bin`, `build:bin:cmake` and
  `brewctl up`'s auto-rebuild produce the same binaries in `dist/bin/`, with native MLX coordinator routes on
  (`MATRIX_MLX_NATIVE_COORD` defaults to 1).
- `brewctl` and `cofiswarm-desktop` both run binaries from `dist/bin/` (`MATRIX_BIN_DIR` overrides for
  brewctl). The proxy respawns the coordinator from its own directory, not the project root.
- `build-dist.sh` wipes `dist/`, builds the UI, runs `build-dist-bin.sh` (clean CMake rebuild, `--bash-build`
  for the shell build), stages, writes `BUILD_INFO.json` + `SHA256SUMS`, and gates on `verify-dist.sh`
  (no tests, maps, `.default*` markers, host paths or absolute dylib links).
- `SOURCE_DATE_EPOCH` is the commit time, so our binaries are byte-identical per commit (the conda-forge
  dylibs are pinned only by libpq major).
- The macOS build targets `MATRIX_MACOS_MIN` (14.0, `yyyyy/macos_target.sh`); `verify-dist.sh` fails anything
  that needs newer. Homebrew libraries need a recent macOS, so `yyyyy/macos_deps.sh` supplies libpq from
  conda-forge and a static prometheus-cpp, under `$MATRIX_PREFIX/build-deps` (first run downloads).
- The macOS dist also ships `bin/llama-server` (`yyyyy/macos_llama.sh`: the pinned llama.cpp, static, not tuned to
  the build CPU); `bin/engine-env.mjs` points the CLI at it and at the venv's Python for MLX.
- Mac starter setups (`dist/config/mac-*.json`) come from `DATA/config/mac-starters.json` via
  `build_starters.py`. They are not roster profiles, so `brewctl --engine` never picks one.
- `bundle_native_libs.sh` bundles those dylibs into `dist/bin/lib` (`@rpath`), so dist runs on a Mac
  without them.
- `dist/config/default.json` is `build_swarm_config.py --stock --output`. Its agents are the
  live `swarm-config.json` roster when that file exists (descriptions, prompts, and the rest);
  coordinator/ui/rag stay the tracked stock, so saved modes and presets do not ship. With no
  live roster, the agents are the stock build.
- `dist/docker/pgvector/` is the RAG image: `ccc_docker/pgvector/Dockerfile` plus the compose file,
  with its initdb mount pointed at `python/migrations/rag`. `install.sh` builds that image when Docker
  is up (`--no-docker` skips). It does not start the container.
- `cofiswarm-desktop` copies its config to `~/.matrix/run` only on the first start or with an explicit
  `--config`/`--profile`, because Launch saves roster edits into that copy.
- `npm pack` never rewrites a finished `dist/`. `xxxxx/prepack.sh` ships it as built and refuses one that is
  stale, dirty or altered, so a dirty tree cannot pack, even with `--dry-run`. `verify-dist.sh` and the scan
  preflight check `SHA256SUMS`, so `--dry-run` needs a clean build too; only a missing `dist/` stages one.
- Tarballs refuse a dirty tree (`--allow-dirty` overrides).

## Model catalog

`DATA/config/model-catalog.json` is the one table of what can be fetched. `models_hf.sh` (llama),
`vllm-models.sh` (vllm) and `mlx-models.sh` (mlx) read it through `model_catalog.py` (`--list`,
`--model ID`, `--skip ID`).

MLX loads a model **directory**, never a `.gguf`: an agent on `backend: mlx` with a GGUF path fails the
proxy pre-flight with "MLX model directory not found". `mlx-models.sh` fetches whole mlx-community repos
into `$MATRIX_MODEL_DIR/MLX/MLX/`, where the proxy scan finds them, through a `.partial` dir renamed only
when complete. It refuses off Apple Silicon and uses the first interpreter with `huggingface_hub`, in
the proxy's order (`MATRIX_MLX_PYTHON`, the MLX envs, then `vllm-env`).

```bash
bash ccc_scripts/mlx-models.sh --list                 # known MLX models
bash ccc_scripts/mlx-models.sh                        # the defaults: coder 7B + foreman 1B
bash ccc_scripts/mlx-models.sh --model mlx-phi4-mini  # one more, by id
```

When mlx-community has no build, `gguf-to-mlx.py` converts a local GGUF (llama and qwen2 only; phi3,
gemma2 and deepseek2 are refused). It fetches only the original repo's `config.json` and tokenizer,
checks them against the GGUF's shapes, and dequantizes the weights locally with the `gguf` package.
Not with `mx.load`: mlx 0.32 dequantizes Q4_K wrongly and the model it yields produces garbage. For
llama it also undoes llama.cpp's Q/K permutation (`gguf_mlx_map.py`). A Q4_K_M quantized again is
close to the mlx-community build (Qwen2.5-Coder-7B: identical top-5 tokens, KL 0.03), so prefer
`mlx-models.sh` when it has the model. It holds every tensor as float16, peaking at about 5x the GGUF
size in RAM (7B: 20 GiB), and refuses a model that would not fit.

```bash
python ccc_scripts/gguf-to-mlx.py $MATRIX_MODEL_DIR/small/Llama-3.2-1B-Instruct-Q4_K_M.gguf
python ccc_scripts/gguf-to-mlx.py MODEL.gguf --hf-repo OWNER/REPO --q-bits 8   # other repo, 8-bit
```

What is on disk comes from the proxy scan, `GET /api/models`. The UI uses only that; there is no static
`models.json` fallback. `vram` holds measurements with their card and context only. An empty list means
unmeasured, not zero.

## vLLM backend

vLLM is optional and self-contained. Delete these three and the stack is unchanged: the conda env
`matrix-vllm`, the weights under `$MATRIX_MODEL_DIR/vllm/` (never the GGUF tree), and your own roster profile
(`DATA/config/rosters/README.md` has a vLLM placement example). No vLLM profile is shipped; the UI's Stack
engine selector can also switch a roster to vLLM.

The C++ side needs no changes: `proxy_configure_spawn.cpp` branches per port group,
`proxy_validate_vllm.cpp` validates, `matrix_env.cpp` resolves the interpreter.

```bash
bash ccc_scripts/install-linux-vllm.sh          # conda env matrix-vllm (--check / --force)
bash ccc_scripts/vllm-models.sh --list          # known AWQ models
bash ccc_scripts/vllm-models.sh --model coder7b # -> $MATRIX_MODEL_DIR/vllm/
./ccc_scripts/cofiswarm-2-launch.sh --profile NAME   # a vLLM profile you create
```

- **The env name is load-bearing.** `matrix_env.cpp` probes
  `~/{miniforge3,mambaforge,miniconda3,anaconda3}/envs/matrix-vllm/bin/python3` and
  `/opt/conda/envs/matrix-vllm/bin/python3`, first hit wins. Any other name silently falls back to
  `/usr/bin/python3`, which has no vllm and surfaces later as an opaque spawn failure. `MATRIX_VLLM_PYTHON`
  overrides it.
- **vLLM cannot read GGUF.** `proxy_validate_vllm.cpp` rejects a `.gguf` path and a bare HuggingFace id. It
  wants a directory with `config.json` + safetensors + tokenizer.
- **`VLLM_USE_FLASHINFER_SAMPLER=0` is exported deliberately**, by the launcher and `matrix-env.sh`. FlashInfer
  JIT-compiles its sampling kernel at engine start with the `nvcc` on PATH. When that toolkit is older than
  torch's CUDA (here nvcc 12.0 vs torch cu130), the build fails on its bundled CCCL headers and the engine
  aborts with `EngineCore failed to start`, which looks like an OOM and is not. Unset it once the toolkit matches.
- **Leave room for the RAG embedder.** It needs ~0.5 GB of VRAM under `gpu_mem_util`, or RAG stops working.
  vLLM cannot share a GPU with llama servers; see `docs/roster-profiles.md`.

## Conda env failures

- Activating `matrix-vllm` and running `./brewctl up` resolves `#!/usr/bin/env python3` into an env without
  the control-plane packages. `cofiswarm-2-launch.sh` catches this through `cofiswarm-check-conda.sh` (exact
  `CONDA_DEFAULT_ENV` match). `brewctl_preflight.py` checks packages before any import, names what is missing,
  the interpreter and `conda activate vllm-env`, and exits 2.
- Do not patch a single import. It only moves the crash to the next one (`pydantic`, then
  `prometheus_client`, then `asyncpg`).
- The env was `mlx-env` until Aug 2026. For the MLX interpreter, `matrix_env.cpp` still probes `matrix-mlx` →
  `mlx-env` → `mlx` → `vllm-env`, so a pre-rename install keeps working.

## No Go link in the CLI

- The CLI runs only this repo's stack, in the foreground; Ctrl-C stops it. Positional arguments fail with
  "unknown argument". Do not bring back the `up`/`down` subcommands, `--legacy`, `MATRIX_LEGACY`,
  `COFISWARM_CUTOVER`, `COFISWARM_REPOS_ROOT` or any delegation to the Go stack's scripts.
- Go-side release gates may still read `$HOME/cofiswarmdev` or expect tag `v1.1.0-migration`. That is
  for the Go repos to fix; nothing here calls into them.

## llama.cpp binary

- `MATRIX_LLAMA_SERVER` defaults to `${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp/build/bin/llama-server`
  on every OS, via `llama-bin.sh`. `cofiswarm-2-launch.sh` sets it (and exits 1 on an OS other than
  Darwin/Linux), and `matrix-env.sh` sets it as a fallback, so `brewctl up --engine llama` works without the
  wrapper instead of falling through to the proxy's `/usr/local/bin/llama-server`.
- A preset `MATRIX_LLAMA_SERVER` wins, and so does `matrix-env.local.sh` (gitignored, sourced later by
  `brewctl`). Put a non-default build there.
- A missing binary only warns. The UI and proxy come up, and only the model-serving agents fail.
- **Build llama.cpp static** (`-DBUILD_SHARED_LIBS=OFF`, in `install-linux-llama.sh`, `llama.sh`,
  `build-llama-cuda.sh`). A shared build links libllama/libggml through an absolute build-tree RPATH /
  `LC_RPATH`, so moving the tree breaks it unless a symlink stays at the old path. The static binary (Metal
  and CUDA alike) runs from anywhere.
- **Upgrade llama.cpp by moving the pin, not pulling.** All three scripts build the commit in
  `ccc_scripts/llama-patches/llama-ref` with the patches beside it applied (`llama-pin.sh`).
- `migrate-opt-prefix.sh` moves an old `/opt/matrix` tree and rewrites a shared build's path to `$ORIGIN` /
  `@loader_path` (patchelf; install_name_tool + codesign), leaving a symlink only if it cannot.
- Do not use `/Users/Shared/llama/llama-server` (Apr 2026). It has a dangling `@rpath` to `libmtmd.0.dylib`
  and crashes on load.
