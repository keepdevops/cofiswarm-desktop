# Cofiswarm / Matrix — Installing the Compiled Distribution

This `dist/` tree is a self-contained build: native C++ binaries, the web UI, the
Python orchestration sidecars, and config. Run `bash install.sh` once, then launch
it with `node cofiswarm-desktop.mjs` from inside this directory.

```
dist/
  cofiswarm-desktop.mjs       the Node launcher — `node cofiswarm-desktop.mjs` starts everything
  install.sh       one-command setup (chmod + Python venv + preflight)
  bin/        coordinator, proxy            (native C++ executables)
  web/        the built React UI
  config/     swarm-config (default.json) plus coordinator.json and stack-defaults.json
  python/     orchestration + rag-ingest sidecars + requirements.txt (+ .venv after setup)
  docker/pgvector/   RAG Dockerfile + compose (image built by install.sh)
  INSTALL.md  this file
```

## Requirements

| Component | Needed for | Notes |
|---|---|---|
| **Node ≥ 18** | running `cofiswarm-desktop.mjs` + serving the UI | required |
| **C++ binaries** | coordinator + proxy | shipped in `dist/bin/` — macOS **14+ arm64** or Linux **x64/arm64** |
| **`libpq`, `prometheus-cpp`** | the coordinator needs both | macOS: nothing to install, they ship with the binaries. **Linux (Debian/Ubuntu):** `sudo apt install libpq5 libprometheus-cpp-core1.0`, or the Fedora/RHEL equivalents (`libpq`, `prometheus-cpp`). These are the **runtime** libs, not the `-dev` packages. All required at coordinator **load time** even if RAG/metrics are unused — a missing one fails with *"error while loading shared libraries"* (Linux). (`proxy` links only system libs.) |
| **`llama-server`** (llama.cpp) | LLAMA agents | macOS: included in `bin/`. Linux: build it and set `MATRIX_LLAMA_SERVER` |
| **GGUF / MLX model files** on disk | the agents | `node cofiswarm-desktop.mjs models` fetches the roster's (see [Models](#models)); set `MATRIX_MODEL_DIR` (default `/opt/cofiswarm-desktop/models` on every OS) |
| **Python ≥ 3.10** | orchestrate modes (map_reduce/speculative/critic_debate/tree_of_thought) + RAG | optional; `mlx` requires macOS/arm64 |
| **pgvector** (Postgres) | RAG retrieval/indexing | optional; reachable via `RAG_DSN` |
| **Docker** | the pgvector image `install.sh` builds from `docker/pgvector/Dockerfile` | optional; `--no-docker` skips the build |

Without the Python venv the app still runs **C++-only** — the four Python modes and RAG
embedding are simply disabled.

## Models

```bash
node cofiswarm-desktop.mjs models              # download the roster's missing GGUF files
node cofiswarm-desktop.mjs models --list       # the catalogue
node cofiswarm-desktop.mjs models --profile mac-16gb   # macOS starter setups: mac-16gb, mac-mlx
node cofiswarm-desktop.mjs models --model ID   # one entry; --defaults for the default set
```

Files go to `MATRIX_MODEL_DIR` from `huggingface.co` (`MODELS_HF_BASE` overrides).
Before downloading it checks the roster fits this machine's GPU memory, the
check Launch applies: on a Mac an over-limit roster isn't downloaded (`--anyway`
overrides); on Linux it only warns. The downloader is `scripts/models_hf.sh` and
needs `bash`, `curl` and `python3`.

The MLX backend loads a model directory, not a `.gguf`. On Apple Silicon,
`scripts/gguf-to-mlx.py` converts a local Llama or Qwen2 GGUF into one under
`MATRIX_MODEL_DIR/MLX/MLX/`, fetching only the original config and tokenizer:

```bash
python/.venv/bin/python scripts/gguf-to-mlx.py "$MATRIX_MODEL_DIR/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf"
```

It holds the model as float16 while converting, about 5x the GGUF size in RAM.

`node cofiswarm-desktop-uninstall.mjs` stops this tree's processes and removes its
runtime data; a tarball is not an npm install, so delete the `dist/` directory
yourself afterwards.

## Network binding

No license or activation step is required — `cofiswarm-desktop` starts unconditionally.

The coordinator and proxy bind to **`127.0.0.1`** (loopback only) by default. They
have **no authentication in front of them**, so exposing them beyond the local
machine is an explicit opt-in:

```bash
MATRIX_BIND_HOST=0.0.0.0 node cofiswarm-desktop.mjs   # reachable on the LAN — put auth in front
```

Support: **bret@coficube.com**.

## Install

Run this `dist/` tree directly — everything it needs is bundled here.

```bash
cd dist

# 1. Set up: chmod the binaries, build the Python venv, build the RAG image.
#    --no-python skips the venv. --no-docker skips the pgvector image.
bash install.sh

# 2. Launch.
node cofiswarm-desktop.mjs
```
Then open **http://localhost:3000**.

`install.sh` flags: `--no-python` (skip the venv), `--no-docker` (skip the RAG image), `--python <bin>` (pick the interpreter).

When Docker is running, `install.sh` builds `cofiswarm-desktop/pgvector` from `docker/pgvector/Dockerfile`. It does not start the database. Start it with:

```bash
docker compose -f docker/pgvector/docker-compose.yml -p matrix-rag up -d   # listens on :5433
```

## Run-time flags (all optional)
```
node cofiswarm-desktop.mjs \
  --port 3002              # proxy port
  --coordinator-port 8000  # C++ coordinator
  --ui-port 3000           # web UI
  --orchestrate-port 3003  # Python orchestrate sidecar
  --rag-port 8001          # Python rag-ingest sidecar
  --rag-embedder mlx       # mlx (macOS) | llama (Linux); hash for tests only
  --config config/default.json
```
Environment overrides: `MATRIX_PROXY_PORT`, `MATRIX_COORDINATOR_PORT`, `MATRIX_UI_PORT`,
`ORCH_SIDECAR_PORT`, `RAG_INGEST_PORT`, `RAG_INGEST_EMBEDDER`, `RAG_EMBED_PORT`, `RAG_EMBED_MODEL`,
`MATRIX_MODEL_DIR`.

## What gets launched
| Service | Port | Process |
|---|---|---|
| Coordinator | 8000 | `bin/coordinator` |
| Proxy | 3002 | `bin/proxy` |
| Web UI | 3000 | Node static server |
| Orchestrate sidecar | 3003 | `python/.venv` (only if the venv exists) |
| RAG ingest | 8001 | `python/.venv` (only if the venv exists) |

Press `Ctrl-C` to stop all of them.

## Rebuilding this distribution
From a source checkout: `bash ccc_scripts/build-dist.sh` recompiles `dist/` (web + C++ +
Python + config + this file). Add `--dist-tarball` to also emit the shippable
`cofiswarm-desktop-<plat>-dist-<YYYYMMDD-HHMMSSZ>.tar.gz` (+ `.sha256`), stamped with the
build's UTC date and time. See that script for details.
