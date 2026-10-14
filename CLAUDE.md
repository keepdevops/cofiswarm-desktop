# cofiswarmdev — Cofiswarm Desktop

Local-first multi-agent LLM workbench, sold as **Cofiswarm Desktop** and shipped as the npm
package **`@keepdevops/cofiswarm-desktop`** (bin: `cofiswarm-desktop` →
`ccc_scripts/bin/cofiswarm-desktop.mjs`). Targets a **single local PC**: Apple Silicon
macOS, or Linux x64/arm64. Intel macOS is unsupported — the CLI refuses to run.

**Product split.** This repo is **Cofiswarm Desktop**; the Go lineage in `~/cofiswarm/repos` is
**Cofiswarm Server**, a separate product. The rename is **customer-facing only**: package, CLI,
UI titles, docs, `legal/LICENSE-DESKTOP.md`. Internal identifiers keep the `matrix` name on
purpose — `MATRIX_*` env vars, `matrix_env.*`, `matrix.*` messages, `/opt/matrix`, `~/.matrix`.
Do not rename them: it is ~1,900 hits of churn and would collide with Go's `COFISWARM_*` names.

This is a **commercial, licensed product**, not just a repo. Treat `legal/`, `licensing/`,
and `licensing-server/` as production code.

## Do not confuse with the sibling lineages

| Path | Lineage | Target |
|---|---|---|
| `~/cofiswarmdev/` | this one, root `329dab9` | **single local PC — M3 / Linux** |
| `~/cofiswarm/repos/` | 44 standalone Go repos | networked, multi-host |
| `~/matrix-project/` | root `e69dd56` | unrelated third lineage |

Separate codebases with unrelated git roots — they do not merge. `cofiswarm-deploy/repos.json`
names this repo as the `monorepo` the Go components were extracted from; that is **provenance,
not a sync target**. A newer commit date on one lineage does not make another stale.

**They are not connected at runtime either** — see "No link to the Go lineage" below.

## Layout

```
ccc_code/cpp/       C++ coordinator + proxy source (cpp_core/)
ccc_config/         agents/, coordinator.json, system_cluster.yaml
ccc_docker/         Dockerfiles (dev, metal, vllm-metal), pgvector/, production/
ccc_inf/            backends/ + orchestration/ (Python: lifecycle, rag/store.py)
ccc_scripts/        brewctl, bin/cofiswarm-desktop.mjs, build + launch scripts
ccc_test/           repo-level tests (launcher/) — node --test ccc_test/launcher/*.test.mjs
ccc_ui/             React app (src/, public/, splash/)
coordinator/ proxy/ built C++ services
licensing/ legal/ licensing-server/   license issue + verify + activation server
```

## Architecture & ports

```
React UI :3000 ──▶ proxy :3002 (C++) ──▶ coordinator :8000 (C++) ──▶ agent backends
                                          ├─ modes: flat · pipeline · cascade · router
                                          ├─ per-mode rosters · presets · circuit breaker
                                          └─ SSE streaming · conversation threads
orchestrate sidecar :3003        rag ingest :8001
```

Overridable via `MATRIX_UI_PORT`, `MATRIX_PROXY_PORT`, `MATRIX_COORDINATOR_PORT`,
`ORCH_SIDECAR_PORT`, `RAG_INGEST_PORT`, or `--port` / `--coordinator-port` / `--ui-port` /
`--orchestrate-port` / `--rag-port`.

**The C++ `coordinator` and `proxy` are live and central here.** In the `~/cofiswarm` Go
lineage the equivalents are archived — do not carry that judgement across. Extending them
in this repo is normal work.

## RAG is pgvector here — not sqlite-vec

Verified in code: `ccc_inf/orchestration/rag/store.py`, `ccc_code/cpp/yyyyy/cpp_core/src/rag_client.cpp`.
Zero `sqlite-vec` references in this repo. It runs as a **Docker container** (`ccc_docker/pgvector/`).

The `~/cofiswarm` Go lineage went serverless sqlite-vec and purged pgvector; **that migration
did not happen here.** Do not "fix" this repo to sqlite-vec.

RAG ops go through `brewctl rag`: `index` · `query` · `sources` · `delete` · `purge-files` · `health` · `export`.
`brewctl rag export <session> -o FILE` writes one swarm session's agent notes as Markdown (read-only)
for OpenHands to build from; see `docs/rag-history-only.md`.
Embedders are `hash` or `mlx` (**not** `nomic` — that is the Go lineage's embedder).
`brewctl rag index` additionally requires `RAG_ALLOW_FILE_INGEST=1`.

## Running it

`brewctl` (`ccc_scripts/brewctl.py`) is the local orchestrator:

```bash
./ccc_scripts/brewctl up --no-index   # pgvector + sidecar + proxy + UI
./ccc_scripts/brewctl down
./ccc_scripts/brewctl check           # running llama-server processes
./ccc_scripts/brewctl agents          # roster + backend overrides
./ccc_scripts/brewctl shutdown        # stop UI, proxy, coordinator, workers
```

`ccc_scripts/cofiswarm-2-launch.sh` is the blessed wrapper — it checks conda, pins
`MATRIX_LLAMA_SERVER` (per-OS, see Gotchas), then runs `brewctl up --no-index`.
`cofiswarm-3-down.sh` is its counterpart: `brewctl down`, stop the pgvector container
if Docker is present, then `brewctl check`.

Both wrappers, and the `run_shutdown()` they reach through `brewctl`, run on **macOS and
Linux**. Platform-specific steps are branched, not assumed: the launchd plist unload is
Darwin-only (on Linux there is no unit to stop), and port lookup falls back `lsof` → `ss`
→ `fuser` since lsof is standard on macOS but optional on a minimal Linux install.
`ccc_scripts/matrix-kill.sh` is the cross-platform blunt instrument for when `brewctl down`
itself cannot run — it pkills the stack and frees every port the services bind.

**`--no-index` is a privacy control, not an optimisation.** It keeps the repo from being
crawled so application source never leaks into the vector store. RAG is fed only by live
`/ingest-agent` (`agent://…`) and the sessions backfill. To index a directory, do it
deliberately: `./brewctl up --index-path DIR`.

Dev UI only: `npm start` (craco, :3000). C++ binaries: `npm run build:bin`.

**Dev builds what ships.** `build-dist.sh` is the reference build; `npm run build:bin`,
`build:bin:cmake` and `brewctl up`'s auto-rebuild produce the same binaries
(native MLX coordinator routes on — `MATRIX_MLX_NATIVE_COORD` defaults to 1)
into the same `dist/bin/`, which is where `brewctl` and `cofiswarm-desktop` both run
them from (`MATRIX_BIN_DIR` overrides for brewctl). The proxy respawns the
coordinator from its own directory, not the project root.

`npm publish` is deliberately blocked by `prepublishOnly`.

## Environment

Conda env **`mlx-env`** (`environment.yml`, python 3.11, mlx-lm via pip). This env is
*required* here — and it sets `CC=/opt/homebrew/opt/llvm/bin/clang`, which **breaks the Go
builds in `~/cofiswarm`**. Deactivate it before working in that lineage.

## Licensing — enforcement removed

The runtime **no longer enforces a licence**. `resolveLicense()` is gone from
`bin/cofiswarm-desktop.mjs`, the stack starts unconditionally, and `cofiswarm-desktop activate` is a
no-op that says so. The *terms* in `legal/` are unchanged — this is still
proprietary software; only the technical gate went away.

The signing/verification tooling is still present and functional, so do not
delete it casually: `bin/license.mjs` is the **single verify implementation**,
imported by `licensing/license.mjs`, `licensing/issue.mjs`, and
`licensing-server/smoke.mjs`.

**Bind host no longer comes from the licence.** It is `127.0.0.1` in both paths —
`cofiswarm-desktop.mjs` defaults to it, and `ccc_scripts/matrix-env.sh` (which `brewctl`
sources) exports it. Neither the proxy nor the coordinator has any auth in front
of it, so `0.0.0.0` is an explicit `MATRIX_BIND_HOST` opt-in. A "why can't
anything reach it from another machine" report is usually this, working correctly.

## No link to the Go lineage

This repo and `~/cofiswarm/repos` are **separate products** (Cofiswarm Desktop and
Cofiswarm Server) and are deliberately disconnected. Do not reconnect them.

- The CLI runs **only this repo's stack**, in the foreground; Ctrl-C stops it. The Sprint 14
  delegation to `cofiswarm-deploy/scripts/stack-up.sh` — the `up`/`down` subcommands,
  `--legacy`, `MATRIX_LEGACY`, `COFISWARM_CUTOVER`, `COFISWARM_REPOS_ROOT` — was removed on
  2026-10-02. Positional arguments now fail with "unknown argument".
- `scaffold-all-repos.sh` (the generator for the Go repos) was removed from here.
- The cutover/migration history docs that described the bridge were removed on 2026-10-14.

Some Go-side release gates in `cofiswarm-deploy/test/scripts/` may still read
`$HOME/cofiswarmdev` or expect tag `v1.1.0-migration`; those are fixed in the Go repos, not here.

## Gotchas

- **`MATRIX_LLAMA_SERVER` is resolved per-OS by `cofiswarm-2-launch.sh`**, from `uname -s`:
  - **macOS** → `/Users/Shared/llama/llama.cpp-master/build/bin/llama-server`. Do *not*
    use `/Users/Shared/llama/llama-server` (Apr 2026) — it has a dangling `@rpath` to
    `llama.cpp/build/bin/libmtmd.0.dylib` and crashes on load; the `llama.cpp-master`
    build ships its dylibs alongside the binary.
  - **Linux** → `${MATRIX_PREFIX:-/opt/matrix}/llama.cpp/build/bin/llama-server`, the path
    `install-linux-tree.sh` builds and writes into the profile.
  - Any other `uname -s` exits 1. A preset `MATRIX_LLAMA_SERVER` wins, and so does
    `matrix-env.local.sh` (gitignored, sourced later by `brewctl`) — that is where a
    non-default build belongs. A missing binary only warns: the UI and proxy come up
    without it, and only the model-serving agents fail.
- `cofiswarm-desktop` exits 1 if `dist/bin/proxy` or `dist/bin/coordinator` are missing — run `npm run build:bin`.
  Binaries at the repo root (`./proxy`, `./coordinator`) are from the old dev layout and are no longer used.
- There is no `Makefile`; build/test logic is in `ccc_scripts/`. Do not look for `make test` here.
- **No ZeroMQ.** The Sprint 60 bus (`zmq-bridge`, `observer`, `zmq_broker`, `MATRIX_ZMQ_*`)
  was removed on 2026-10-14; streaming is HTTP/SSE only. Do not reintroduce it.
- 250–300 LOC per file; no silent failures — every error path logs explicitly.
