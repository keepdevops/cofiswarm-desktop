# Installing Cofiswarm Desktop

## One command

```bash
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash
```

Non-interactive (approve package installs without a prompt):

```bash
curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --yes
```

What that does:

1. Detects `darwin-arm64`, `linux-x64`, or `linux-arm64`
2. Reuses prerequisites already present (Node 22+, `python3`, Docker, `llama-server` on PATH or `~/llama.cpp/build/bin/llama-server`)
3. Only installs what is missing. Asks once before sudo / package installs unless `--yes`:
   - Node.js >= 22: NodeSource on Linux, Homebrew when writable on macOS, otherwise the official nodejs.org tarball unpacked under the install root
   - Debian/Ubuntu runtime libs for the coordinator (`libpq5`, `libprometheus-cpp-core1.0`, `libgomp1`)
   - Optional Python >= 3.11 (skip with `--no-python`; failures only warn)
   - Optional Docker for RAG (skip with `--no-docker`; missing Docker only warns)
4. If Homebrew is present but its prefix is not writable by your user, brew is skipped with one clear note. Fallbacks: official Node tarball, ggml-org `llama-*-bin-macos-arm64` (or Ubuntu) prebuild into the install root
5. Downloads one small default GGUF (`Llama-3.2-1B-Instruct-Q4_K_M.gguf`, skip with `--no-models`)
6. Downloads and verifies `cofiswarm-desktop-<platform>-dist.tar.gz` from
   [Releases](https://github.com/keepdevops/cofiswarm-desktop/releases)
7. Runs the bundled `dist/install.sh`, writes a starter roster so every agent points at that GGUF, installs a `cofiswarm-desktop` launcher under `~/.local/bin`, and runs a health check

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

| OS | Arch | Release asset |
|---|---|---|
| macOS 14+ | `arm64` (Apple Silicon) | `cofiswarm-desktop-darwin-arm64-dist.tar.gz` (and timestamped copy) |
| Linux | `x64` (`x86_64`) | `cofiswarm-desktop-linux-x64-dist.tar.gz` |
| Linux | `arm64` / `aarch64` | `cofiswarm-desktop-linux-arm64-dist.tar.gz` when published |

Intel macOS and Windows are not supported.

v2.1.4 publishes macOS arm64 and Linux x64. Linux arm64 is accepted by the installer when that asset appears on Releases.

---

## Manual release download

1. Open https://github.com/keepdevops/cofiswarm-desktop/releases
2. Download `cofiswarm-desktop-<platform>-dist.tar.gz` (+ `.sha256` if present)
3. Extract and set up:

```bash
tar -xzf cofiswarm-desktop-linux-x64-dist.tar.gz
cd dist
bash install.sh
node cofiswarm-desktop.mjs
```

Linux note: install `libpq5` and `libprometheus-cpp-core1.0` (Debian/Ubuntu), set
`MATRIX_LLAMA_SERVER` to a llama.cpp build, and place GGUFs under `MATRIX_MODEL_DIR`
(default under `~/.local/share/cofiswarm-desktop/models` after the one-command install).

---

## Models and inference

The one-command path downloads a single starter GGUF and rewrites the roster so every
agent uses it. Add more weights later:

```bash
cofiswarm-desktop models
# or from the install root:
node dist/cofiswarm-desktop.mjs models --list
```

`llama-server` after install: `$COFISWARM_HOME/llama/llama-server` (wrapper around PATH, Homebrew, or a ggml-org prebuild).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Installer refuses Intel macOS | Unsupported; use Apple Silicon or Linux |
| Homebrew "not writable" / Permission denied | Expected on a shared brew prefix. The installer skips brew and uses official Node + ggml-org llama-server downloads |
| `llama-server` already on PATH | Reused automatically; no brew install |
| Coordinator missing shared libraries (Linux) | Install `libpq5` and `libprometheus-cpp-core1.0` |
| Want C++ only | `--no-python` |
| Skip the ~1B GGUF download | `--no-models` (agents need a file before they answer) |
