# Installing CofiSwarm on a New Machine

Step-by-step setup for a fresh macOS (Apple Silicon) or Linux (x64 / arm64) box.

There are three ways to install. Pick one:

- **[Path A — End user (tarball)](#path-a--end-user-tarball)** — fastest. Extract
  the prebuilt distributive tarball and run it. Use this if you just want to *run*
  the swarm.
- **[Path C — npm on macOS](docs/install-npm-macos.md)** — install the
  `cofiswarm-desktop` command globally with npm and run the stack from it.
  Apple Silicon only; for now the package is built locally with `npm pack`.
- **[Path B — From source (developers)](#path-b--from-source-developers)** — clone
  the repo, build the C++ binaries yourself, and run the full dev stack. Use this
  if you want to modify the code.

---

## Supported platforms

| OS | Arch | Notes |
|---|---|---|
| macOS | `arm64` (Apple Silicon) | Full support, incl. MLX backends |
| Linux | `x64`, `arm64` | C++ + llama.cpp; MLX is Apple-Silicon only |

> Intel macOS (`x64`) and 32-bit targets are **not** supported — the CLI refuses
> to run.

---

## Prerequisites

Install these first. The exact versions matter for the binaries to load.

| Tool | Version | Why | Install |
|---|---|---|---|
| **macOS** | 14 or newer, Apple Silicon | Intel Macs are refused. Built for macOS 14; tested on 26–27 | — |
| **Command Line Tools** | — | macOS: clang (C++17), git, SDK | `xcode-select --install` |
| **Homebrew** | — | macOS: installs the libraries below | [brew.sh](https://brew.sh) |
| **Node.js** | ≥ 22 | CLI launcher, React UI (`package.json` `engines`) | `brew install node` / [nodejs.org](https://nodejs.org) |
| **npm** | ≥ 10 | Package install | ships with Node |
| **conda** (Miniforge) | — | **Path B** — the `vllm-env` env: Python 3.11, `brewctl`, sidecars, RAG | `brew install --cask miniforge` |
| **Python** | ≥ 3.10 | **Path A** — the tarball's sidecar venv | `brew install python` |
| **Docker** | any recent | pgvector container for RAG (optional but recommended) | [docker.com](https://www.docker.com) |
| **C++17 toolchain** | — | **Path B only** — builds `coordinator` + `proxy` | Command Line Tools (macOS) / `apt install build-essential` (Linux) |
| **CMake** | ≥ 3.20 | **Path B only** — the native build is CMake-driven | `brew install cmake` / `apt install cmake` |
| **Ninja** | any | **Path B only**, optional — much faster builds (falls back to Make) | `brew install ninja` / `apt install ninja-build` |
| **libpq** | — | **Path B only** — the coordinator links it (RAG retrieval) | macOS: fetched from conda-forge by the build (first run downloads; `brew install pkg-config`)<br>Linux: `apt install libpq-dev` |
| **prometheus-cpp** | — | **Path B only** — coordinator `/metrics`; built in-tree if absent | macOS: compiled by the build<br>Linux: `apt install prometheus-cpp-dev` (optional) |
| **MLX** (`mlx-lm`) | — | **Apple Silicon only** — MLX backends + embedder | included in `environment.yml` |
| **llama.cpp** | — | The model server (`llama-server`), built static with Metal | `bash ccc_scripts/llama.sh` (macOS) / `install-linux.sh` (Linux) |

> **macOS shortcut:** `bash ccc_scripts/install-macos.sh --check-only` reports
> everything missing from this table with the command that fixes it; `--yes`
> installs it. **Linux:** `bash ccc_scripts/install-linux.sh`.

> **Linux note:** if `prometheus-cpp` is unavailable for your distro, the build
> fetches and compiles it in-tree automatically; no action needed.

Verify the basics:

```bash
node -v        # v22+
npm -v         # 10+
conda --version     # Path B (Miniforge)
python3 --version   # 3.10+ (Path A)
docker --version    # optional, for RAG
```

You also need a local **inference server** and at least one **GGUF / MLX model**
on disk before the swarm can answer prompts — see
[Step 5: Models & inference server](#step-5-models--inference-server).

---

## Path A — End user (tarball)

### 1. Get the distribution

You receive a self-contained `cofiswarm-desktop-<platform>-dist-<stamp>.tar.gz` (built via
`ccc_scripts/build-dist.sh --dist-tarball`). It bundles the C++ binaries
(`proxy`, `coordinator`), the web UI, the Python sidecars, config, and its own
`INSTALL.md`. Extract it and `cd` into the `dist/` tree:

```bash
tar -xzf cofiswarm-desktop-darwin-arm64-dist-20261002-141530Z.tar.gz   # or the linux-x64 / linux-arm64 tarball; the suffix is the build's UTC date+time
cd dist
```

### 2. Set up

```bash
bash install.sh
```

`install.sh` makes the binaries executable and builds a Python venv for the
orchestration + RAG sidecars from the bundled `requirements.txt`. Add
`--no-python` to run **C++-only** (orchestrate modes and RAG disabled).

### 3. Launch

```bash
node cofiswarm-desktop.mjs
```

No license or activation step is required. This starts the proxy (`:3002`),
coordinator (`:8000`), React UI (`:3000`), and — when the venv and Docker are
available — the orchestrate (`:3003`) and rag-ingest (`:8001`) sidecars.

Everything binds to **`127.0.0.1`** (loopback) by default. There is no
authentication in front of the proxy or coordinator, so reaching them from
another machine is an explicit opt-in:

```bash
MATRIX_BIND_HOST=0.0.0.0 node cofiswarm-desktop.mjs
```

### 4. Open the UI

Open <http://localhost:3000>, then:

```
CONFIGURE → choose engine + agents → LAUNCH SWARM
→ wait for ONLINE → type a prompt → BROADCAST (Cmd+Enter)
```

### 5. Stop

`Ctrl+C` in the terminal running `node cofiswarm-desktop.mjs`.

Skip ahead to [Step 5: Models & inference server](#step-5-models--inference-server)
if the swarm reports no model.

---

## Path B — From source (developers)

### 1. Clone the repo

```bash
git clone https://github.com/keepdevops/cofiswarmdev.git
cd cofiswarmdev
```

**macOS — one command.** From the clone, this runs every step below (brew
packages, the `vllm-env` conda env, `npm ci`, the native build, llama.cpp) and a
pre-flight check:

```bash
bash ccc_scripts/install-macos.sh --check-only   # report what is missing
bash ccc_scripts/install-macos.sh --yes          # install + build
bash ccc_scripts/install-macos.sh --yes --models # also fetch the default GGUF models
```

On Linux the equivalent is `bash ccc_scripts/install-linux.sh`. The manual
steps follow.

### 2. Install Node dependencies

```bash
npm ci
```

`npm ci` installs exactly what `package-lock.json` pins. It also runs
`postinstall` (a sidecar venv, which the source checkout does not
use — `MATRIX_SKIP_POSTINSTALL=1` skips it). It does **not** build the C++
binaries — do that next.

### 3. Build the C++ production binaries

Builds `coordinator` + `proxy` (and the modes static lib):

```bash
npm run build:bin
```

This runs `ccc_scripts/yyyyy/build_cpp_binaries.sh` — the same build
`build-dist.sh` ships, with native MLX coordinator routes on — then installs the
binaries into `dist/bin/` via `install_cpp_binaries.sh`. Dev and shipped use the
same binaries in the same place. Requires the C++ toolchain and the libraries
from the prerequisites.

`npm run build:bin:cmake` builds the same binaries with CMake + Ninja (parallel,
incremental). Useful flags — pass them to the script directly:

```bash
bash ccc_scripts/yyyyy/build_cpp_cmake.sh --clean      # full rebuild
bash ccc_scripts/yyyyy/build_cpp_cmake.sh --debug      # CMAKE_BUILD_TYPE=Debug
bash ccc_scripts/yyyyy/build_cpp_cmake.sh --sanitize   # AddressSanitizer
bash ccc_scripts/yyyyy/build_cpp_cmake.sh --no-fetch   # fail if prometheus-cpp is missing
```

C++ **unit-test** binaries are built separately and only when needed.

> **macOS gotcha:** if `proxy` dies on launch with *"Code Signature Invalid"*,
> ad-hoc sign it: `codesign --force --sign - dist/bin/proxy` (same for
> `coordinator`).

### 4. Create the Python control-plane env `vllm-env`

`brewctl`, the orchestrate modes and the RAG pipeline run in the conda env
**`vllm-env`**, whichever engine serves the models:

```bash
conda env create -n vllm-env -f environment.yml          # macOS (adds MLX)
conda env create -n vllm-env -f environment-linux.yml    # Linux
conda activate vllm-env
```

The name is load-bearing: `cofiswarm-2-launch.sh` refuses any other env. Despite
the name it is **not** the vLLM backend — that optional env is `matrix-vllm`
(Linux/NVIDIA only). On Linux there is no MLX embedder or MLX backend: RAG uses the
`llama` embedder (a llama.cpp embedding server on `RAG_EMBED_PORT`, model
`bge-base-en-v1.5` in `$MATRIX_MODEL_DIR/embed/`), and agents run on llama.cpp or vLLM.

### 5. Pre-flight check

Verify ports, binaries, and models are in place:

```bash
python3 ccc_scripts/brewctl check
```

### 6. Launch the stack

```bash
conda activate vllm-env
./ccc_scripts/cofiswarm-2-launch.sh       # checks the env, then brewctl up --no-index

# …or directly: pgvector (Docker) + RAG sidecar + proxy + UI
./ccc_scripts/brewctl up --no-index
```

Keep `--no-index`: it stops the repo being crawled into the vector store, so
application source never reaches RAG. Index a directory only deliberately, with
`--index-path DIR`.

| Service | Port |
|---|---|
| React UI | `:3000` |
| proxy | `:3002` |
| orchestrate sidecar | `:3003` |
| coordinator (C++) | `:8000` |
| rag-ingest sidecar | `:8001` |
| pgvector (Docker) | `:5433` |

### 7. Open the UI

<http://localhost:3000> → **CONFIGURE → LAUNCH SWARM → BROADCAST**.

### 8. Stop

```bash
./ccc_scripts/brewctl down          # stop UI/proxy/coordinator/workers/sidecars
./ccc_scripts/cofiswarm-3-down.sh   # same, plus the pgvector container
```

---

## Step 5: Models & inference server

The swarm dispatches to **local** inference backends — nothing runs until a model
and server are present. The proxy spawns `llama-server` / MLX backends lazily on
the first request.

1. **Place model files** (default location):

   ```
   /opt/cofiswarm-desktop/models/...      # every OS; override with MATRIX_MODEL_DIR
   ```

   Fetch what the roster needs (upstream filenames, skipped when already present):

   ```bash
   node ccc_scripts/bin/cofiswarm-desktop.mjs models   # the roster's missing files, after a GPU fit check
   bash ccc_scripts/models_hf.sh --list   # what the catalogue offers
   bash ccc_scripts/models_hf.sh          # the defaults (several GB)
   ```

   An installed package or tarball has the same command: `cofiswarm-desktop models`
   or `node cofiswarm-desktop.mjs models`.

2. **Build `llama-server`** — on macOS `bash ccc_scripts/llama.sh` builds a static
   Metal binary at the default path below (`install-linux.sh` does this on Linux).
   Or point at a build of your own:

   ```bash
   export MATRIX_LLAMA_SERVER=/path/to/llama.cpp/build/bin/llama-server
   ```

   > The default is `${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp/build/bin/llama-server`
   > on every OS; set `MATRIX_LLAMA_SERVER` to use a build elsewhere.

3. **Apple Silicon (MLX):** with `mlx-lm` installed, MLX routes are handled
   natively by the C++ coordinator — no separate Python process needed.

4. Re-run `python3 ccc_scripts/brewctl check` to confirm the models are detected.

---

## Verify the install

Once the stack is up, send a prompt from the UI, or hit the API directly:

```bash
curl -s -X POST http://localhost:3002/api/architect \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Write a hello-world in Python"}'
```

A healthy response is `{ "agents": { ... }, "final": ..., "meta": ... }`. The
first request loads the model, so it can take ~30s on a cold start.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `cofiswarm-desktop` / proxy refuses to run on Intel mac | Unsupported platform — use Apple Silicon or Linux. |
| Proxy exits *"Code Signature Invalid"* (macOS) | `codesign --force --sign - dist/bin/proxy` |
| `/api/architect` hangs | Too many stale llama/RAG procs overloading the box — `brewctl down` then `brewctl up`; keep router `max_select` low. |
| RAG / pgvector errors | Ensure Docker is running; `python3 ccc_scripts/brewctl rag health`. |
| No model found | Set `MATRIX_LLAMA_SERVER` and place models under `/opt/cofiswarm-desktop/models`. |

For a deeper prerequisites walkthrough and tuning guide, see
[`docs/xxxxx/SETUP.md`](docs/xxxxx/SETUP.md).
