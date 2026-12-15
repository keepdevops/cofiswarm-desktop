# Running Cofiswarm Desktop with npm on macOS

This guide installs the `cofiswarm-desktop` command globally with npm and runs the
whole stack from it: proxy, coordinator, web UI and the Python sidecars. It covers
**Apple Silicon Macs only**. Intel Macs are refused by the CLI.

> **Not on the npm registry yet.** `@keepdevops/cofiswarm-desktop` is not published
> (`npm publish` is blocked on purpose by `prepublishOnly`). Until it is, you build
> the package tarball from a source checkout with `npm pack` and install that file.
> Once it is published, step 2 becomes `npm i -g @keepdevops/cofiswarm-desktop`.

---

## 1. Prerequisites

| Need | Why | Install |
|---|---|---|
| Apple Silicon Mac, macOS 14+ | the shipped binaries are `darwin-arm64`, built for macOS 14 | — |
| **Node.js ≥ 22.12**, npm ≥ 10 | the CLI and UI server | `brew install node` |
| **Python ≥ 3.11** on `PATH` | orchestrate modes + RAG sidecars | `brew install python@3.12` |
| `llama-server` (llama.cpp) | serves GGUF model agents | included in the package |
| GGUF / MLX model files | the agents | `cofiswarm-desktop models`, see [step 4](#4-models-and-llama-server) |
| Docker (optional) | the pgvector container for RAG (step 4) | [docker.com](https://www.docker.com) |

Stock macOS `python3` is the Command Line Tools **3.9**, which is too old. If no
Python ≥ 3.11 is found, the install still succeeds but the stack runs
**C++-only**: the Python orchestrate modes and RAG are disabled.

The C++ binaries bring their own libraries (`dist/bin/lib`), so you do **not**
need `brew install libpq prometheus-cpp` for the npm install.

```bash
node -v             # v22.12+
python3.12 --version
```

## 2. Build and install the package

From a clean source checkout (see [INSTALL.md Path B](../INSTALL.md#path-b--from-source-developers)
for the build toolchain):

```bash
cd ~/cofiswarmdev
bash ccc_scripts/build-dist.sh      # stack down first; builds dist/ (web, C++, python, config)
npm pack                            # → keepdevops-cofiswarm-desktop-<version>.tgz
T="$PWD/$(ls keepdevops-cofiswarm-desktop-*.tgz | tail -1)"
npm i -g --allow-scripts="$T" "$T"
```

`--allow-scripts` names the tarball's full path, not the package name; see
[npm 11 and install scripts](#npm-11-and-install-scripts).

`npm pack` ships the existing `dist/` build unchanged and refuses one that is
stale: built from another commit, from uncommitted changes, or with a dirty
checkout. Commit first, rebuild, then pack.

The tarball can be copied to another Apple Silicon Mac and installed there with
the same two `T=` and `npm i -g` lines; the target needs only step 1's prerequisites.

### What the install does

`postinstall` runs automatically and:

1. makes `dist/bin/proxy` and `dist/bin/coordinator` executable;
2. finds a Python ≥ 3.11 (`python3`, then `python3.14` … `python3.11`) and creates
   a venv at `dist/python/.venv` inside the installed package;
3. upgrades pip + setuptools and installs the sidecar requirements (incl. `mlx`).

If the Python step fails it prints why and carries on. After installing a newer
Python, re-run it by hand:

```bash
node "$(npm root -g)/@keepdevops/cofiswarm-desktop/ccc_scripts/postinstall.mjs"
```

Set `MATRIX_SKIP_POSTINSTALL=1` to skip `postinstall` entirely.

### npm 11 and install scripts

npm 11 checks install scripts against an allow list. Install without one and it
warns:

```
npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
npm warn install-scripts   @keepdevops/cofiswarm-desktop@2.1.4 (postinstall: node ccc_scripts/postinstall.mjs)
```

As of npm 11.20 this is only a warning and `postinstall` still runs. With
`--strict-allow-scripts`, or a later npm that makes it the default, the install
fails or skips the script. Without the script there is no venv, and
`cofiswarm-desktop` runs C++-only with orchestrate modes and RAG disabled.

**Allow it by the tarball's path, not the package name.** npm matches a name
only for packages from the npm registry. For a tarball it matches the exact
resolved path, because a tarball can claim any name. So
`--allow-scripts=@keepdevops/cofiswarm-desktop`, which npm's own warning
suggests, has no effect on a tarball install, and the warning stays. Use the
path, as in step 2:

```bash
T="$PWD/keepdevops-cofiswarm-desktop-2.1.4.tgz"   # the full path to your tarball
npm i -g --allow-scripts="$T" "$T"
```

`npm config set allow-scripts=… --location=user` doesn't help either: the path
changes with every version. Once the package is on the registry, the name form
(`--allow-scripts=@keepdevops/cofiswarm-desktop`) is the one to use.

To check that it ran, look for the venv:
`ls "$(npm root -g)/@keepdevops/cofiswarm-desktop/dist/python/.venv/bin/python"`.
If it is missing, run `postinstall` by hand with the command above.

## 3. Run it

```bash
cofiswarm-desktop
```

It runs in the foreground and logs each service. Open <http://localhost:3000>.

| Service | Port | Started when |
|---|---|---|
| Web UI | 3000 | always |
| Proxy | 3002 | always |
| Coordinator | 8000 | always |
| Orchestrate sidecar | 3003 | the venv exists |
| RAG ingest | 8001 | the venv exists |

**No model runs yet.** Engines start only after a configure: in the UI press
**CONFIGURE → LAUNCH SWARM**, then **BROADCAST** a prompt. Until then, requests
report no reachable agents. (Scripted equivalent: POST the roster's `agents` array
to `http://127.0.0.1:3002/api/configure`.) The first prompt loads the model, so
expect ~30 s on a cold start.

Press **Ctrl-C** to stop. The launcher asks the proxy to shut down its model
servers before stopping the other processes.

## 4. Models and llama-server

The npm package includes `llama-server` (llama.cpp with Metal) but no models;
`cofiswarm-desktop models` downloads them, both GGUF files and MLX directories.

- **llama-server.** The bundled one is used. To use your own build instead:

  ```bash
  export MATRIX_LLAMA_SERVER=/path/to/llama-server
  ```

- **Models.** Agent configs name models as `${MATRIX_MODEL_DIR}/…`, which defaults to
  `/opt/cofiswarm-desktop/models`. Creating that directory needs `sudo` once.
  Or point at your own:

  ```bash
  export MATRIX_MODEL_DIR="$HOME/models"
  ```

  Then fetch what the roster needs:

  ```bash
  cofiswarm-desktop models              # the roster's missing files (stock roster: 4 files, 17.7 GB)
  cofiswarm-desktop models --list       # the catalogue
  cofiswarm-desktop models --model ID   # one catalogue entry, e.g. llama3.2-1b (0.8 GB)
  cofiswarm-desktop models --defaults   # the catalogue's default set (13 files, 65.8 GB)
  cofiswarm-desktop models --defaults --skip ID   # the default set minus one entry
  ```

  `--skip` and `--all` only change a catalogue selection, so they need `--defaults`,
  `--model` or `--tag`. On their own they are refused rather than fetching tens of GB.
  Options that pick different sets are refused too rather than one being dropped:
  `--defaults` with `--model` or `--tag`, `--list` with anything, and `--config` or
  `--profile` with a catalogue selection.

  Downloads come from `huggingface.co` (set `MODELS_HF_BASE` to use a mirror) and
  skip files already present, so an interrupted run can simply be repeated; an
  empty file left behind by one counts as missing and is fetched again. A file
  the catalogue doesn't know is named so you can place it yourself. If the roster
  names a quant you don't have but another quant of the same model is on disk (a
  Q4 for a Q5), Launch uses that one, and `models` says so rather than downloading.

  **Fit check.** Before downloading, `models` checks that the roster fits this
  machine's GPU memory, the same check Launch applies. The roster's MLX models
  count too, since they share the Mac's GPU memory, and so do draft models (named
  by `draft_model` or by `--spec-draft-model` / `--model-draft` in `extra_args`).
  Agents without `gpu_layers` follow `MATRIX_DEFAULT_GPU_LAYERS`, as at Launch:

  ```
  [cofiswarm-desktop] models: fits — about 17.8 of 28.1 GB GPU memory (metal)
  ```

  If it doesn't fit on a Mac, nothing is downloaded, because Launch would refuse
  the roster. Choose smaller models, or pass `--anyway` to download regardless. On
  Linux it is a warning only: Launch isn't refused there, but with the weights
  alone over the card's memory, engines may fail to load or run partly on the CPU,
  so choose smaller models or lower `gpu_layers`. With `MATRIX_MEMORY_BUDGET=off`
  both checks are off.

  If `/opt/cofiswarm-desktop/models` isn't writable, `models` stops before
  downloading and says how to fix it: `export MATRIX_MODEL_DIR="$HOME/models"`, or
  create the directory once with `sudo`.

  At every start the launcher prints one line when roster models are missing:

  ```
  [cofiswarm-desktop] models: 1 of 4 roster model files missing (4 agents affected) — fetch them with: cofiswarm-desktop models
  ```

- **MLX.** On Apple Silicon the C++ coordinator serves MLX routes natively, using
  the `mlx` installed into the sidecar venv.

- **RAG (optional).** `cofiswarm-desktop` does not start pgvector. Run it yourself;
  from a checkout, with Docker running:

  ```bash
  bash ccc_scripts/rag-docker-compose.sh up   # builds the image on first run; listens on :5433
  ```

  The coordinator and the rag-ingest sidecar connect to
  `postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag` by default; set `RAG_DSN`
  to use another database. Without pgvector, everything except RAG still works.

### Starter setups

The default roster needs about 18 GB of GPU memory, which suits a Mac with 32 GB
or more. Two others ship with it; give the same `--profile` to both commands:

| Mac memory | Setup | What runs where |
|---|---|---|
| 16 GB | `mac-16gb` | llama.cpp only: Coder 7B for the coding agents, Phi-4-mini for the rest |
| 32 GB or more | (default) | llama.cpp only |
| 32 GB or more | `mac-mlx` (optional) | the coding agents on MLX, the rest on llama.cpp; no faster than llama.cpp in our M3 Max test |

```bash
cofiswarm-desktop models --profile mac-16gb
cofiswarm-desktop --profile mac-16gb
```

## 5. Options

```bash
cofiswarm-desktop --help
```

| Flag | Env var | Default |
|---|---|---|
| `--port <n>` | `MATRIX_PROXY_PORT` | 3002 |
| `--coordinator-port <n>` | `MATRIX_COORDINATOR_PORT` | 8000 |
| `--ui-port <n>` | `MATRIX_UI_PORT` | 3000 |
| `--orchestrate-port <n>` | `ORCH_SIDECAR_PORT` | 3003 |
| `--rag-port <n>` | `RAG_INGEST_PORT` | 8001 |
| `--rag-embedder <mlx\|hash>` | `RAG_INGEST_EMBEDDER` | `mlx` |
| `--profile <name>` | — | `default` (`dist/config/<name>.json`) |
| `--config <path>` | — | see below |

`cofiswarm-desktop models [--list | --defaults | --model ID | --skip ID | --all | --tag T] [--anyway] [--config P | --profile N]`
downloads models (step 4); `cofiswarm-desktop --help` lists the same.

Other environment variables: `MATRIX_MODEL_DIR`, `MODELS_HF_BASE`, `MATRIX_GPU_LIMIT_MB`
(the GPU memory limit to plan against, in MiB), `MATRIX_DEFAULT_GPU_LAYERS` (GPU
layers for agents without `gpu_layers`), `MATRIX_LLAMA_SERVER`,
`MATRIX_PREFIX` (moves the whole `/opt/cofiswarm-desktop` root), `RAG_DSN` and
`MATRIX_BIND_HOST`.

**Network binding.** Everything listens on `127.0.0.1`. The proxy and coordinator
have no authentication, so exposing them is an explicit opt-in:

```bash
MATRIX_BIND_HOST=0.0.0.0 cofiswarm-desktop   # reachable on the LAN; put auth in front
```

## 6. Config and saved state

The roster is chosen in this order, first match wins:

1. `--config <path>`
2. `--profile <name>` (bundled `dist/config/<name>.json`)
3. `./matrix.config.json` in the current directory
4. `~/.matrix/config.json`
5. the bundled default

Runtime state lives in **`~/.matrix/run/`**: `swarm-config.json`, `logs/`,
`agent_logs/` and `config/`. Pressing **Launch** in the UI saves the roster to
`~/.matrix/run/swarm-config.json`, and later starts **keep** it. Pass `--config`
or `--profile` to replace the saved roster with a fresh copy.

## 7. Update and uninstall

**Update:** build and pack the new version, then install the new tarball with
the step 2 `T=` and `npm i -g` lines. The
saved roster in `~/.matrix/run/` is kept.

**Uninstall:**

```bash
cofiswarm-desktop-uninstall --dry-run   # show what would be removed
cofiswarm-desktop-uninstall             # stop processes, remove runtime data, npm uninstall -g
cofiswarm-desktop-uninstall --keep-data # keep ~/.matrix/ and /tmp/matrix-*
```

Add `--yes` to skip the prompts. Plain `npm uninstall -g @keepdevops/cofiswarm-desktop`
removes only the package and leaves `~/.matrix/` behind.

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `npm i -g` fails with `EACCES` under `/opt/homebrew/lib/node_modules` | npm's global folder belongs to another macOS account (common when Homebrew was installed by a different user). Don't use `sudo`; install to a prefix you own: `npm i -g --prefix ~/.npm-global --allow-scripts="$T" "$T"`, then add `~/.npm-global/bin` to `PATH` (e.g. in `~/.zshrc`). |
| `Unsupported platform: darwin-x64` | Intel Mac, or Node running under Rosetta. Use an arm64 Node (`node -p process.arch` → `arm64`). |
| `Missing binary: …/dist/bin/proxy` | The tarball was packed without a built `dist/bin/`. Run `build-dist.sh`, pack again, reinstall. |
| `Python venv not found (dist/python/.venv)` at launch, with no Python error during install | npm skipped `postinstall`. Reinstall with the tarball's full path as the allow value (`npm i -g --allow-scripts="$T" "$T"`, step 2), or run `postinstall` by hand. |
| `Python sidecar setup skipped: Python >= 3.11 not found` | `brew install python@3.12`, then re-run `postinstall` (step 2). |
| Proxy dies with *"Code Signature Invalid"* | `codesign --force --sign - "$(npm root -g)/@keepdevops/cofiswarm-desktop/dist/bin/proxy"` (same for `coordinator`). |
| UI loads but agents are unreachable | Nothing was configured. Press **CONFIGURE → LAUNCH SWARM**. |
| Agent fails to start, `llama-server` not found | Build it (step 4) or set `MATRIX_LLAMA_SERVER`. |
| Launch refused: `GPU memory: model weights need … but this Mac's GPU limit is …` | The roster's models don't fit the memory macOS lets the GPU use (about ⅔ of RAM on 8–16 GB Macs). Pick smaller models in the UI or run fewer distinct models. To try anyway, set `MATRIX_MEMORY_BUDGET=off`. `cofiswarm-desktop models` runs the same check before it downloads. |
| `models: N of M roster model files missing` at start, or Model file not found | Run `cofiswarm-desktop models`. Files go to `MATRIX_MODEL_DIR` (default `/opt/cofiswarm-desktop/models`). |
| `models: cannot check fit: …` | The CLI couldn't read the GPU limit from `dist/bin/proxy`; it downloads without the check, and Launch still applies it. |
| `EADDRINUSE` / port busy | Another stack is running, maybe `brewctl up` from a checkout. Stop it, or move ports with the flags above. |
| RAG errors | pgvector is not running. Start Docker, then the container (step 4), or set `RAG_DSN`. |
| Can't reach it from another machine | Working as intended: it binds loopback. See `MATRIX_BIND_HOST`. |
