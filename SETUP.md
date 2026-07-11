# Cofiswarm / Matrix Swarm — Setup Guide

Step-by-step instructions to get from a fresh clone to a running swarm on
**macOS** and **Linux**, including MLX, llama.cpp, and vLLM backends.

Last updated: July 2026

---

## Prerequisites

| Requirement | Notes |
|---|---|
| macOS 14+ (Apple Silicon recommended) | MLX requires Metal / Apple Silicon. Intel Macs can run LLAMA-only swarms. |
| Linux (Ubuntu 22.04 / 24.04) | For vLLM GPU support install NVIDIA drivers + CUDA. |
| Node ≥ 18 < 23, npm ≥ 9 | `node --version`, `npm --version` |
| C++17 toolchain | macOS: `xcode-select --install`. Linux: `sudo apt install build-essential`. |
| Python ≥ 3.10 | Used by `brewctl`, orchestration, RAG, and the MLX coordinator. |
| `llama-server` on `PATH` | Build from [llama.cpp](https://github.com/ggerganov/llama.cpp) or install via Homebrew. |
| `mlx_lm` (Apple Silicon only) | `pip install mlx-lm` in your active environment. |
| Docker Desktop / Docker Engine | Model Runner for vLLM; pgvector container for RAG. |
| GGUF or MLX model files | See [Model paths](#5-model-paths) below. |

---

## 1. Clone and install

```bash
git clone https://github.com/keepdevops/cofiswarmdev.git
cd cofiswarmdev

# System dependencies
brew install libpq                       # macOS
# sudo apt install libpq-dev build-essential curl git   # Linux

# Node / frontend dependencies
MATRIX_SKIP_POSTINSTALL=1 npm install
```

---

## 2. Conda / Python environment

```bash
conda env update -n mlx-env -f environment.yml
conda activate mlx-env

# Verify
./ccc_scripts/cofiswarm-check-conda.sh
```

`environment.yml` pins `mlx-lm`, `pydantic`, `structlog`, `psycopg2`, and the
other Python dependencies used by the orchestration layer and RAG pipeline.

On Apple Silicon you can bootstrap MLX + a Metal-enabled llama.cpp with
`./setup-mlx.sh`.

---

## 3. Build native components

```bash
npm run build:bin        # wraps ccc_scripts/yyyyy/build_cpp_binaries.sh
# or, for a full distributable build:
# bash ccc_scripts/build-dist.sh
```

This compiles the **coordinator** and **proxy** from `ccc_code/cpp/yyyyy/`. The
optional `matrix_config_service` binary is built if CMake finds its sources.
Re-run after any change under `ccc_code/cpp/`.

---

## 4. LLM backend options

Backends are mixable within one swarm — assign any engine per agent in the UI.

- **MLX (best on Apple Silicon)** — served by `mlx_lm server` (spawned by the
  proxy). No extra steps once `mlx_lm` is installed.
- **llama.cpp** — ensure `llama-server` is on your `PATH`; loads `.gguf` files.
- **vLLM (best for NVIDIA GPUs / Docker)** — an OpenAI-compatible endpoint.
  Default is a single shared Docker Model Runner at `http://127.0.0.1:12434/v1`
  (`ccc_docker/docker-vllm-config.json`). A standalone server on `:8080` is also
  supported via `models-config.toml`:

  ```bash
  # Standalone vLLM (Linux/CUDA example)
  docker run --gpus all -d --name vllm-server -p 8080:8000 \
    vllm/vllm-openai:latest --model meta-llama/Llama-3.1-8B-Instruct
  ```

  See `vLLM-Setup.sh` for a scripted install.

---

## 5. Model paths

Agent profiles in `ccc_config/agents/*.json` reference models as:

```
"${MATRIX_MODEL_DIR}/path/to/model.gguf"
```

`MATRIX_MODEL_DIR` defaults to `/Users/Shared/llama/models` on macOS. Override:

```bash
export MATRIX_MODEL_DIR=/your/models/root
```

Place GGUF files under that directory. MLX model directories (not single files)
go anywhere — set the path explicitly per agent in the UI or in the agent JSON.
`ccc_scripts/build_swarm_config.py` expands `${MATRIX_MODEL_DIR}` at build time
and fails loudly if any variable is unresolved.

---

## 6. Environment defaults (optional)

```bash
source ccc_scripts/matrix-env.sh
```

Sets `MATRIX_MODEL_DIR`, `MATRIX_LLAMA_SERVER`, `MATRIX_MLX_PYTHON`, and conda /
venv activation if present. Safe to source from your shell profile.

---

## 7. Pre-flight check

```bash
python3 ccc_scripts/brewctl check
```

Verifies required ports are free (3000, 3002, 8000), that `llama-server` and/or
`mlx_lm` are on `PATH`, that at least one model is accessible under
`MATRIX_MODEL_DIR`, and that Node / npm versions satisfy requirements. Fix any
reported issue before proceeding.

---

## 8. Generate swarm config

```bash
python3 ccc_scripts/build_swarm_config.py
```

Merges `ccc_config/coordinator.json` and all `ccc_config/agents/*.json` into
`swarm-config.json`. Pre-built variants (`swarm-config-16gb.json`,
`swarm-config-32gb.json`, `swarm-config-8agents-text-image.json`) are included —
copy one over `swarm-config.json` if it matches your hardware. You can also
generate one from `models-config.toml` with `python3 configure_models.py`.

---

## 9. Launch

```bash
python3 ccc_scripts/brewctl launch     # proxy + UI
# or, to also bring up pgvector + sidecars:
# python3 ccc_scripts/brewctl up
```

Starts the React UI on `:3000` and the Node proxy on `:3002`; the C++
coordinator handles MLX agents natively. Open `http://localhost:3000` →
**CONFIGURE** → choose engine + agents → **LAUNCH SWARM** → wait for ONLINE.

> **Note:** `brewctl up`/`launch` spawns no `llama-server`s on its own — you must
> POST `/api/configure` (the UI's LAUNCH SWARM) to bring models up.

---

## 10. Shutdown and reaping

```bash
python3 ccc_scripts/brewctl shutdown       # stop UI, proxy, coordinator, workers
python3 ccc_scripts/brewctl down --full    # also stop sidecars / pgvector
python3 ccc_scripts/brewctl reap           # kill orphaned llama-servers (add --dry-run to preview)
```

`brewctl reap` kills generation `llama-server` processes that no live coordinator
agent uses — reclaiming duplicated multi-GB model weights left resident after a
reconfigure. Embeddings servers (`--embeddings`) are always spared, and it
refuses to reap if the coordinator is unreachable.

---

## 11. RAG setup (optional)

```bash
# Start pgvector (convenience wrapper)
bash ccc_scripts/rag-docker-compose.sh up

# Index one or more directories
python3 ccc_scripts/brewctl rag index ./ccc_code/cpp --embedder hash
python3 ccc_scripts/brewctl rag index ./ccc_code/cpp ./ccc_inf/orchestration --embedder hash

# Re-index after code changes
python3 ccc_scripts/brewctl rag index . --embedder hash --force

# Query the index
python3 ccc_scripts/brewctl rag query "kv router" --embedder hash
python3 ccc_scripts/brewctl rag query "session management" --top-k 5 --embedder hash
```

`brewctl up`/`launch` auto-indexes when the container is running. Override the
DSN with `RAG_DSN=postgresql://...`. `ccc_scripts/rag-docker-compose.sh`
subcommands: `up`, `down`, `restart`, `logs`, `status`, `wait`, `psql`, `nuke`.

---

## 12. Config HTTP service (optional)

For multi-process or CI setups, run `matrix_config_service` as a shared config
store:

```bash
./matrix_config_service --config /path/to/swarm-config.json --port 8011
```

Then set `MATRIX_SWARM_CONFIG_SERVICE=http://host:8011` in the coordinator's
environment. It loads config via `GET /api/v1/config` at startup and persists
mode/preset edits via `PUT /api/v1/config`.

---

## 13. Verify

```bash
bash ccc_code/cpp/yyyyy/tests/run.sh
```

Runs the integration suite against mock agents on isolated ports (no real models
needed, ~30 s). All should pass before deploying to a shared environment.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| UI shows OFFLINE | LAUNCH SWARM not clicked, or coordinator failed to start — check `logs/coordinator.log`. |
| Port already in use | `lsof -i :<port>` to find the holder; `brewctl shutdown` first. |
| `${MATRIX_MODEL_DIR}` unresolved | Export the variable before launching; check `matrix-env.sh`. |
| RAM stays high after shutdown | Run `python3 ccc_scripts/brewctl reap` to clear orphaned `llama-server`s. |
| MLX server not responding | Check `logs/mlx_coordinator.log`; ensure `mlx_lm` is installed in the active Python env. |
| vLLM not starting | Open Docker Desktop → Model Runner; verify the GPU is available. |
| Build fails: missing headers | Run `xcode-select --install`; ensure `clang++` supports C++17. |
| Tests fail on port reuse | `python3 ccc_scripts/brewctl shutdown`, then re-run the suite. |

---

## SBOM

Generate SPDX + CycloneDX software bills of materials with `./generate-sbom.sh`
(uses Syft) and validate with `python3 validate-sbom.py`. See
[README.md](README.md#sbom-software-bill-of-materials).

For a quick-reference of UI controls, modes, and agent roles, see
[docs/HELP.md](docs/HELP.md).
