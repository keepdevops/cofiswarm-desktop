# Cofiswarm / Matrix — Installing the Compiled Distribution

This `dist/` tree is a self-contained build: native C++ binaries, the web UI, the
Python orchestration sidecars, and config. Run `bash install.sh` once, then launch
it with `node matrix.mjs` from inside this directory.

```
dist/
  matrix.mjs       the Node launcher — `node matrix.mjs` starts everything
  install.sh       one-command setup (chmod + Python venv + preflight)
  license.mjs      license verification (used by matrix.mjs)
  pubkey.pem       license public key
  bin/        coordinator, proxy            (native C++ executables)
  web/        the built React UI
  config/     swarm-config presets (default.json, 16gb.json, 32gb.json, 8agents.json)
  python/     orchestration + rag-ingest sidecars + requirements.txt (+ .venv after setup)
  INSTALL.md  this file
```

## Requirements

| Component | Needed for | Notes |
|---|---|---|
| **Node ≥ 18** | running `matrix.mjs` + serving the UI | required |
| **C++ binaries** | coordinator + proxy | shipped in `dist/bin/` — macOS **arm64** or Linux **x64/arm64** |
| **`libpq`, `zeromq`, `prometheus-cpp`** | the coordinator dynamically links all three | macOS: `brew install libpq zeromq prometheus-cpp`. **Linux:** `sudo apt install libpq5 libzmq5 libprometheus-cpp-dev` (Debian/Ubuntu) or the Fedora/RHEL equivalents (`libpq`, `zeromq`, `prometheus-cpp`). All required at coordinator **load time** even if RAG/metrics are unused — a missing one fails with *"dyld: Library not loaded"*. (`proxy` + `matrix_config_service` link only system libs.) |
| **`llama-server`** (llama.cpp) on `PATH` | LLAMA agents | required for GGUF model agents |
| **GGUF / MLX model files** on disk | the agents | set `MATRIX_MODEL_DIR` (default `/Users/Shared/llama/models`) |
| **Python ≥ 3.10** | orchestrate modes (map_reduce/speculative/critic_debate/tree_of_thought) + RAG | optional; `mlx` requires macOS/arm64 |
| **pgvector** (Postgres) | RAG retrieval/indexing | optional; reachable via `RAG_DSN` |
| **Docker** | the pgvector container and/or vLLM | optional |

Without the Python venv the app still runs **C++-only** — the four Python modes and RAG
embedding are simply disabled.

## License & activation
This is **licensed commercial software** — a valid license key is required to run it.
After purchase you receive a key; activate it once:

```bash
node matrix.mjs activate <your-license-key>   # stores it at ~/.matrix/license.key
# (npm install exposes the same as: matrix activate <key>)
# (or set MATRIX_LICENSE=<key> in the environment)
```

- **Desktop** license — single device, **non-networked**: the coordinator/proxy bind to
  `127.0.0.1` only; the key is bound to this machine.
- **Server** license — networked; binds `0.0.0.0`; subscription validity is checked
  (with a grace window).

Without a valid license `matrix` refuses to start. See `LICENSE-DESKTOP.md` in this
directory. Purchase / support: **bret@coficube.com**.

## Install

### Option A — via npm (recommended)
```bash
npm i -g @keepdevops/matrix     # postinstall fetches the platform binaries + builds the venv
matrix                          # starts everything
```

### Option B — run this dist/ directly
```bash
cd dist

# 1. Set up: chmod the binaries + build the Python venv + preflight checks.
#    Use --no-python to run C++-only (skips orchestrate modes + RAG).
bash install.sh

# 2. Activate your license, then launch.
node matrix.mjs activate <your-license-key>
node matrix.mjs
```
Then open **http://localhost:3000**.

`install.sh` flags: `--no-python` (skip the venv), `--python <bin>` (pick the interpreter).

## Run-time flags (all optional)
```
node matrix.mjs \
  --port 3002              # proxy port
  --coordinator-port 8000  # C++ coordinator
  --ui-port 3000           # web UI
  --orchestrate-port 3003  # Python orchestrate sidecar
  --rag-port 8001          # Python rag-ingest sidecar
  --rag-embedder mlx       # hash | mlx
  --config config/default.json
```
Environment overrides: `MATRIX_PROXY_PORT`, `MATRIX_COORDINATOR_PORT`, `MATRIX_UI_PORT`,
`ORCH_SIDECAR_PORT`, `RAG_INGEST_PORT`, `RAG_INGEST_EMBEDDER`, `RAG_EMBED_URL`,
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
Python + config + this file). See that script for details.
