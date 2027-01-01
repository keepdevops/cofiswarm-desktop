# Installing Cofiswarm Desktop

## One command

```bash
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash
```

Non-interactive (approve sudo installs without a prompt):

```bash
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --yes
```

What that does:

1. Detects `darwin-arm64`, `linux-x64`, or `linux-arm64`
2. Installs missing prerequisites (asks once before sudo unless `--yes`):
   - Node.js ≥ 22 (NodeSource on Linux, Homebrew `node@22` on macOS)
   - Debian/Ubuntu runtime libs for the coordinator (`libpq5`, `libprometheus-cpp-core1.0`)
   - Optional Python ≥ 3.11 (skip with `--no-python`)
   - Optional Docker for RAG (skip with `--no-docker`; missing Docker is a soft skip)
3. Installs `llama-server` (ggml-org Ubuntu prebuild on Linux, Homebrew `llama.cpp` on macOS)
4. Downloads one small default GGUF (`Llama-3.2-1B-Instruct-Q4_K_M.gguf`, skip with `--no-models`)
5. Downloads and verifies the matching `cofiswarm-desktop-<platform>-dist-*.tar.gz` from
   [Releases](https://github.com/keepdevops/cofiswarm-desktop/releases)
6. Runs the bundled `dist/install.sh`, writes a starter roster so every agent points at that GGUF, installs a `cofiswarm-desktop` launcher under `~/.local/bin`, and runs a health check

Then:

```bash
cofiswarm-desktop
# UI: http://localhost:3000
```

Uninstall:

```bash
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --uninstall
```

Other flags: `--version`, `--tag TAG`, `--dir DIR`, `--no-python`, `--no-docker`, `--no-models`.

Default install root: `~/.local/share/cofiswarm-desktop` (`COFISWARM_HOME` overrides).

---

## Supported platforms

| OS | Arch | Release asset pattern |
|---|---|---|
| macOS 14+ | `arm64` (Apple Silicon) | `cofiswarm-desktop-darwin-arm64-dist-*.tar.gz` |
| Linux | `x64` (`x86_64`) | `cofiswarm-desktop-linux-x64-dist-*.tar.gz` |
| Linux | `arm64` / `aarch64` | `cofiswarm-desktop-linux-arm64-dist-*.tar.gz` |

Intel macOS and Windows are not supported.

If your platform's asset is missing from Releases, the installer exits with a clear message. Current publishes may be Linux x64 only until macOS / Linux arm64 artifacts are built on matching hosts.

---

## Manual release download

1. Open https://github.com/keepdevops/cofiswarm-desktop/releases
2. Download `cofiswarm-desktop-<platform>-dist-<stamp>.tar.gz` (+ `.sha256` if present)
3. Extract and set up:

```bash
tar -xzf cofiswarm-desktop-linux-x64-dist-*.tar.gz
cd dist
bash install.sh
node cofiswarm-desktop.mjs
```

Linux note: install `libpq5` and `libprometheus-cpp-core1.0` (Debian/Ubuntu), set
`MATRIX_LLAMA_SERVER` to a llama.cpp build, and place GGUFs under `MATRIX_MODEL_DIR`
(default `/opt/cofiswarm-desktop/models`, or the path the one-command installer uses under
`~/.local/share/cofiswarm-desktop/models`).

---

## Models and inference

The one-command path downloads a single starter GGUF and rewrites the roster so every
agent uses it. Add more weights later:

```bash
cofiswarm-desktop models
# or from the install root:
node dist/cofiswarm-desktop.mjs models --list
```

`llama-server` default after install: `$COFISWARM_HOME/llama/llama-server`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Installer refuses Intel macOS | Unsupported; use Apple Silicon or Linux |
| "no macOS arm64 release asset" | Publish `cofiswarm-desktop-darwin-arm64-dist-*.tar.gz` from an Apple Silicon build host |
| Coordinator missing shared libraries (Linux) | Install `libpq5` and `libprometheus-cpp-core1.0` |
| Want C++ only | `--no-python` |
| Skip the ~1B GGUF download | `--no-models` (agents need a file before they answer) |
