# Architecture Boundary Audit

Date: 2026-11-18 (third run) · Branch: `refactor/three-layer-architecture` · Base: `627c84c` plus
uncommitted changes. Scope: tracked and new files in `UI/`, `COMPUTE/`, `DATA/` and
`DATA/config/`. Local-only tests, `node_modules` and build directories are excluded.

Rules: `.claude/skills/{presentation,compute,data}-layer/SKILL.md`.

## Result: no open violations

| Layer | Check | First audit | Second | Now |
|---|---|---|---|---|
| Presentation | imports of other layers, direct file access | 2 | 0 | **0** |
| Presentation | network calls outside the API client | 1 | 0 | **0** (one transport: `api/httpClient.js`) |
| Compute, Python | direct file I/O | 19 | 9 | **0** (+1 exempt) |
| Compute, C++ | direct file I/O | 22 | 1 | **0** (+5 exempt) |
| Compute | hardcoded store paths | 21 | 0 | **0** |
| Compute | `UI` imports | 0 | 0 | **0** |
| Data | imports of other layers | 0 | 0 | **0** |

## Enforcement

The boundaries are now checked automatically, not only by this audit:

| What | Tool | Runs in |
|---|---|---|
| UI: `fetch`/`EventSource`/`XMLHttpRequest`/`WebSocket` outside `api/httpClient.js`; imports of `COMPUTE`/`DATA`; components importing an `api/` module other than `api/client.js` | `.oxlintrc.json` (`no-restricted-globals`, `no-restricted-imports` overrides) | `npm run lint`, `build-dist.sh` |
| Compute: `open`, `json.load`/`dump`, `read_text`/`write_text`/`read_bytes`/`write_bytes`, `shutil.copy*`, `std::ifstream`/`ofstream`/`fopen`, store paths, `UI` imports | `ccc_scripts/check_layers.py` | `npm run lint`, `npm run lint:layers`, `build-dist.sh` |
| Data: Python imports of `orchestration`/`ccc_*`; C++ includes other than `json.hpp`, `cari_store/` and the standard library | `ccc_scripts/check_layers.py` | same |

Both were checked against deliberate violations in every layer: each rule fired, and the clean tree passes.

## How each layer is wired now

- **Presentation.** UI code imports backend calls only from `UI/src/api/client.js`, the single facade.
  Every wrapper reaches the network through `send()` / `sendUrl()` in `api/httpClient.js`, which also
  defines `ApiError`. Response types (`SwarmConfig`, `AgentConfig`, `PressureEntry`, `GraphPreset`) and the
  runtime guards that check them are in `api/apiTypes.js`, as JSDoc, since the project has no TypeScript.
- **Compute, Python.** Every function that touches storage takes its repository as a parameter. The entry
  point (CLI or launcher) builds the default.

  | Call site | Injected |
  |---|---|
  | `stack_defaults.use_repo()` | `StackDefaultsRepo` |
  | `_resolve_embedder(coord=)` | `CoordConfigRepo` |
  | `run_launch(pids=, logs=)`, `_already_running(pids)` | `PidfileRepo`, `AgentLogsRepo` |
  | `run_up(logs=)`, `_embed_server_up` / `_sidecar_up` / `_auto_index(logs=)` | `AgentLogsRepo` |
  | `configure_engines(store, port)` | `SwarmConfigRepo` |
  | `_disable_launchd(plist=)` | `LaunchdRepo` |
  | `rebuild_if_stale(installer=)` | `BinaryInstallRepo` |
  | `run_export(files=)` | `ExportRepo` |
  | `apply_migrations(store, migrations=)` | `MigrationsRepo` |
  | `SwarmFactory(repo=)`, `load_roster_file(store=)`, `vllm_ports_from_config(store=)`, `configure_logging(logs=)` | as named |

- **Compute, C++.** The coordinator's `HistoryRepo` and `SessionsRepo` live on `CoordinatorState`, built
  once in `coordinator_set_state_paths`. The proxy's repositories (deployed and active config,
  `config/coordinator.json`, `agent_logs/`, `logs/`) live in `g_stores` (`proxy_stores.h`), built once in
  `matrix_env_init`. Handlers use those instances and never build one.
- **Data.** New this run:
  - Python (`DATA/cari_store/`): `stack_defaults_repo`, `coord_config_repo`, `pidfile_repo`,
    `launchd_repo`, `export_repo`, `migrations_repo`, `binary_install_repo`.
  - C++ (`DATA/cpp/cari_store/`): `history_repo.h`. `history.json` is now written atomically, and a
    corrupt file is moved aside instead of being overwritten. Its format is byte-identical.

## Exemptions (decided: not persistence)

Listed with reasons in `EXEMPT` in `ccc_scripts/check_layers.py` and in `compute-layer/SKILL.md`:

| File | Why |
|---|---|
| `COMPUTE/orchestration/memory_utils.py`, `host_memory.cpp` | `/proc/meminfo` host probe |
| `gguf_kv_shape.cpp`, `proxy_validate_gguf.cpp`, `proxy_validate_gguf_impl.h` | read-only GGUF model headers |
| `proxy_validate.cpp`, `proxy_validate_vllm.cpp` | read-only model `config.json` |
| `proxy_configure_spawn_detach.h` | `/dev/null` for a detached child |

## Resolved after this audit

- **D1.** `json.hpp` and `httplib.h` moved from `COMPUTE/cpp/yyyyy/cpp_core/src/` to `third_party/` at the
  repo root. CMake, `build_cpp_binaries.sh` and `build_cpp_tests.sh` add it to the include path, and
  `DATA/cpp` now compiles with only `DATA/cpp` and `third_party/` on that path.

## Still worth doing (not violations)

- **D2.** The Python and C++ repositories are kept in step by hand. A parity test that runs both on the
  same fixtures would catch drift. That test would be local-only, like every test here.
- **Proxy injection style.** `g_stores` is a process global, like `g_env`. Passing it through the
  configure call chain explicitly would make it a parameter instead.
