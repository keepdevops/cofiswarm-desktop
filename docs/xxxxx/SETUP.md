# CofiSwarm  Setup Guide

Step-by-step instructions to get from a fresh clone to a running swarm.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| macOS (Apple Silicon recommended) | MLX requires Metal / Apple Silicon. Intel Macs are unsupported. |
| Node ≥ 18 < 23, npm ≥ 9 | `node --version`, `npm --version` |
| C++17 toolchain | `xcode-select --install` (macOS) |
| Python ≥ 3.10 | Used by `brewctl`, orchestration, RAG, and MLX coordinator. |
| `llama-server` on `PATH` | Build from [llama.cpp](https://github.com/ggerganov/llama.cpp) or install via Homebrew. |
| `mlx_lm` (Apple Silicon only) | `pip install mlx-lm` in your active environment. |
| Docker Desktop (vLLM or RAG) | Model Runner for GPU-accelerated vLLM servers; pgvector container for RAG. |
| GGUF or MLX model files | See [Model paths](#model-paths) below. |

---

## 1. Clone and install

```bash
git clone https://github.com/keepdevops/cofiswarmdev.git
cd cofiswarmdev
npm install
```

---

## 2. Build C++ binaries

```bash
npm run build:bin
```

This compiles the **coordinator**, **proxy** and **matrix_config_service** from `ccc_code/cpp/yyyyy/cpp_core/src/` and installs them in `dist/bin/`.

Re-run after any change under `ccc_code/cpp/yyyyy/cpp_core/src/`.

---

## 3. Model paths

Agent profiles in `ccc_config/agents/*.json` reference models as:

```
"${MATRIX_MODEL_DIR}/path/to/model.gguf"
```

`MATRIX_MODEL_DIR` defaults to `/opt/cofiswarm-desktop/models` on every OS. Override:

```bash
export MATRIX_MODEL_DIR=/your/models/root
```

Place GGUF files under that directory. MLX model directories (not single files) go anywhere — set the path explicitly per agent in the UI or in the agent JSON.

The build script (`ccc_scripts/build_swarm_config.py`) expands `${MATRIX_MODEL_DIR}` at build time and fails loudly if any variable is unresolved.

---

## 4. Environment defaults (optional)

```bash
source ccc_scripts/matrix-env.sh
```

Sets `MATRIX_MODEL_DIR`, `MATRIX_LLAMA_SERVER`, `MATRIX_MLX_PYTHON`, and conda/venv activation if present. Safe to source in your shell profile.

---

## 5. Check for running servers

```bash
./ccc_scripts/brewctl check
```

Lists running `llama-server` processes with their port, memory and model. It does not check ports, binaries or models, and vLLM and MLX engines do not appear.

Fix any reported issues before proceeding.

---

## 6. Generate swarm config

```bash
python3 ccc_scripts/build_swarm_config.py
```

Merges `ccc_config/coordinator.json` and all `ccc_config/agents/*.json` into `swarm-config.json`. Run after editing any agent file or the coordinator config.

There is one generated `swarm-config.json`. The Workspace auto-tune table sizes that roster from this machine's memory map (`GET /api/memory`).

---

## 7. Launch

```bash
./ccc_scripts/cofiswarm-2-launch.sh
```

Starts:
- **React UI** on `:3000`
- **C++ proxy** on `:3002`
- **C++ coordinator** on `:8000`
- **Python sidecars**: orchestrate on `:3003`, RAG ingest on `:8001`, files on `:8002`
- **Model servers** for the configured roster

Open `http://localhost:3000`. To change the roster: on **Configure Agents** choose an engine and agents → **Workspace Prompt →** → **🚀 Launch Agent Swarm** → wait for **LIVE**.

---

## 8. Shutdown

```bash
./ccc_scripts/brewctl shutdown
```

---

## 9. Conda / Python environment

```bash
conda env update -n vllm-env -f environment.yml
conda activate vllm-env
```

The `environment.yml` pins `mlx-lm`, `pydantic`, `structlog`, `psycopg2`, and other Python dependencies used by the orchestration layer and RAG pipeline.

---

## 10. RAG setup (optional)

```bash
# Start pgvector (convenience wrapper)
bash ccc_scripts/rag-docker-compose.sh up

# Index a directory (one path per run; off without RAG_ALLOW_FILE_INGEST=1)
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./ccc_code/cpp/yyyyy/cpp_core --embedder hash
RAG_ALLOW_FILE_INGEST=1 ./ccc_scripts/brewctl rag index ./ccc_inf/orchestration --embedder hash

# Query the index
./ccc_scripts/brewctl rag query "kv router" --embedder hash
./ccc_scripts/brewctl rag query "session management" -k 5 --embedder hash
```

Filesystem indexing is off by default, which keeps application source out of the vector store. `rag index` and
`brewctl up --index-path DIR` both need `RAG_ALLOW_FILE_INGEST=1`, and exit with an error without it. A plain
`brewctl up` indexes nothing. Override the DSN with `RAG_DSN=postgresql://...`.

`ccc_scripts/rag-docker-compose.sh` subcommands: `up`, `down`, `restart`, `logs`, `status`, `wait` (blocks until `pg_isready`), `psql` (shell into `matrix_rag`), `nuke` (down + volume wipe). Auto-detects `docker compose` vs legacy `docker-compose`.

---

## 11. Optional: config HTTP service

For multi-process or CI setups, run `matrix_config_service` as a shared config store:

```bash
./build/matrix_config_service --config /path/to/swarm-config.json --port 8011
```

Then set `MATRIX_SWARM_CONFIG_SERVICE=http://host:8011` in the coordinator's environment. The coordinator will load config via `GET /api/v1/config` at startup and persist mode/preset edits back via `PUT /api/v1/config`.

---

## 12. Verify

```bash
python3 -m pytest ccc_test/python
```

Tests are local-only, so this needs a checkout that has `ccc_test/`. Runs integration tests against mock agents (no real models needed). All should pass before deploying to a shared environment.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| UI shows OFFLINE | **🚀 Launch Agent Swarm** not clicked, or coordinator failed to start — check `logs/coordinator.log`. |
| Port already in use | Another process holds the port; `lsof -i :<port>` to find it. |
| `${MATRIX_MODEL_DIR}` unresolved | Export the variable before launching; check `matrix-env.sh`. |
| MLX server not responding | Check `logs/mlx_coordinator.log`; ensure `mlx_lm` is installed in the active Python env. |
| vLLM containers not starting | Open Docker Desktop → Model Runner; verify GPU is available. |
| Build fails: missing headers | Run `xcode-select --install`; ensure `clang++` supports C++17. |
| Tests fail on port reuse | Run `./ccc_scripts/brewctl shutdown` first, then re-run `python3 -m pytest ccc_test/python`. |
