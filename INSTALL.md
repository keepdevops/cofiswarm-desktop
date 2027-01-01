# Installing Cofiswarm Desktop

End-user install for a fresh machine. Supported platforms (from the product
`package.json` `os`/`cpu` fields, `INSTALL.md` / `ccc_scripts/dist-install.sh`,
and `ccc_scripts/build-dist.sh` in the application source):

| OS | Arch | Release asset pattern |
|---|---|---|
| macOS 14+ | `arm64` (Apple Silicon) | `cofiswarm-desktop-darwin-arm64-dist-*.tar.gz` |
| Linux | `x64` (`x86_64`) | `cofiswarm-desktop-linux-x64-dist-*.tar.gz` |
| Linux | `arm64` / `aarch64` | `cofiswarm-desktop-linux-arm64-dist-*.tar.gz` |

Intel macOS and Windows are not supported. Do not use this guide on those
hosts; the launcher refuses unsupported platforms.

Releases are published on this repository:
https://github.com/keepdevops/cofiswarm-desktop/releases

---

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| Node.js | ≥ 22 | Launcher and UI (`package.json` `engines`) |
| npm | ≥ 10 | Ships with Node |
| Python | ≥ 3.11 | Optional; orchestrate modes + RAG venv inside the tarball |
| Docker | recent | Optional; builds the pgvector image during `install.sh` |
| Linux runtime libs | distro packages | Coordinator load-time deps (see Linux section) |

Verify:

```bash
node -v        # v22+
npm -v         # 10+
python3 --version   # 3.11+ if you want Python modes / RAG
docker --version    # optional, for RAG
```

You also need local model files and an inference server before agents can
answer prompts (see [Models and inference](#models-and-inference)).

---

## Path 1 — One-line installer (recommended)

From any supported Mac or Linux host:

```bash
curl -fsSL https://raw.githubusercontent.com/keepdevops/cofiswarm-desktop/main/install.sh | bash
```

What it does:

1. Detects `darwin-arm64`, `linux-x64`, or `linux-arm64`
2. Finds the newest GitHub Release asset matching
   `cofiswarm-desktop-<platform>-dist-*.tar.gz` on
   `keepdevops/cofiswarm-desktop`
3. Downloads and extracts it (creates a `dist/` directory)
4. Runs the bundled `dist/install.sh` (chmod binaries, optional Python venv,
   optional RAG image)

Useful flags (clone this repo first, or download `install.sh`):

```bash
./install.sh                  # latest release, install into ./dist
./install.sh --dir ~/apps/cs  # custom parent directory
./install.sh --tag v2.1.4     # pin a release tag
./install.sh --no-python      # pass through to dist/install.sh (C++-only)
./install.sh --no-docker      # skip the RAG image build
./install.sh --download-only  # fetch and extract, do not run dist/install.sh
```

Then:

```bash
cd dist          # or: cd "$INSTALL_DIR/dist"
node cofiswarm-desktop.mjs
```

Open http://localhost:3000 → Configure → Launch Swarm → type a prompt.

Stop with `Ctrl+C` in that terminal.

---

## Path 2 — Manual release download

### macOS (Apple Silicon)

1. Open https://github.com/keepdevops/cofiswarm-desktop/releases
2. Download `cofiswarm-desktop-darwin-arm64-dist-<stamp>.tar.gz`
3. Extract and set up:

```bash
tar -xzf cofiswarm-desktop-darwin-arm64-dist-*.tar.gz
cd dist
bash install.sh
node cofiswarm-desktop.mjs
```

macOS notes (from the distribution install docs):

- macOS 14 or newer on Apple Silicon only
- Homebrew OpenSSL / libpq dylibs ship inside the tarball's `bin/lib` when
  present; no extra brew formulas are required just to start the coordinator
- Optional: `brew install python@3.12` if stock `python3` is too old for the
  sidecar venv
- Optional: Docker Desktop for RAG

### Linux (x64)

1. Download `cofiswarm-desktop-linux-x64-dist-<stamp>.tar.gz` from Releases
2. Install coordinator runtime libraries (Debian/Ubuntu example from
   `ccc_scripts/dist-INSTALL.md`):

```bash
sudo apt install libpq5 libprometheus-cpp-core1.0
```

   Fedora/RHEL equivalents: `libpq` and `prometheus-cpp`. These are runtime
   packages, not `-dev`. Missing ones fail at load with
   `error while loading shared libraries`.

3. Extract and run:

```bash
tar -xzf cofiswarm-desktop-linux-x64-dist-*.tar.gz
cd dist
bash install.sh
node cofiswarm-desktop.mjs
```

Linux notes:

- The Linux tarball does not ship `llama-server`. Build or install llama.cpp,
  then set `MATRIX_LLAMA_SERVER` to that binary before llama agents can answer
- Model directory convention used by the Linux installer path:
  `/etc/opt/llama/models` via `MATRIX_MODEL_DIR`
- CUDA / NVIDIA is optional; CPU `llama-server` works without a GPU

### Linux (arm64)

Same steps as Linux x64, using
`cofiswarm-desktop-linux-arm64-dist-<stamp>.tar.gz` and the same runtime
libraries for your distro.

---

## After install

Default binds are loopback only (`127.0.0.1`). There is no auth in front of the
proxy or coordinator. To listen on the LAN (put your own auth in front):

```bash
MATRIX_BIND_HOST=0.0.0.0 node cofiswarm-desktop.mjs
```

No license or activation step is required.

Bundled `dist/install.sh` flags:

- `--no-python` — skip the sidecar venv (C++-only)
- `--no-docker` — skip building the pgvector image
- `--python BIN` — use a specific Python ≥ 3.11 interpreter

---

## Models and inference

Agents need local weights before prompts succeed.

```bash
# From inside dist/
node cofiswarm-desktop.mjs models              # download missing roster GGUFs
node cofiswarm-desktop.mjs models --list       # catalogue
```

Defaults:

- Built-in model root: `/opt/cofiswarm-desktop/models` (override with
  `MATRIX_MODEL_DIR`)
- Linux often uses `/etc/opt/llama/models`
- `llama-server` default:
  `${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp/build/bin/llama-server`
  (override with `MATRIX_LLAMA_SERVER`)

On Apple Silicon, MLX backends are available when `mlx` / `mlx-lm` are present
in the Python environment the stack uses. MLX is not available on Linux.

Optional RAG needs Docker and the image built by `bash install.sh` (or rebuild
later with the same command).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Installer says unsupported platform | Use Apple Silicon macOS or Linux x64/arm64 |
| `install.sh` cannot find a release asset | Publish a `cofiswarm-desktop-<plat>-dist-*.tar.gz` on this repo's Releases, or pass `--tag` once one exists |
| Coordinator fails with missing shared libraries (Linux) | Install `libpq` and `prometheus-cpp` runtime packages |
| No model / agent not responding | Run `node cofiswarm-desktop.mjs models` and set `MATRIX_MODEL_DIR` / `MATRIX_LLAMA_SERVER` |
| Want C++ only | `bash install.sh --no-python` then launch as usual |

Support contact listed in the distribution tree: bret@coficube.com.
