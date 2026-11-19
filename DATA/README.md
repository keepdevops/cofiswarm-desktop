# DATA: the data layer

Repositories for the files the stack persists. Rules: `.claude/skills/data-layer/SKILL.md`.
The plan this implements: `docs/architecture-audit.md` §0.

| Class | In | File(s) | Format kept |
|---|---|---|---|
| `SessionsRepo` | Python + C++ | `sessions.json` | object keyed by session id, `dump(2)`, no trailing newline |
| `SwarmConfigRepo` | Python + C++ | `swarm-config.json` (deployed or active) | `dump(2)`, no trailing newline |
| `PresetsRepo` | Python + C++ | `presets/<name>.json` | `dump(2)` plus a trailing newline |
| `AgentsRepo` | Python + C++ | `DATA/config/agents/<name>.json` + `<name>.md` prompt | read only; inlines `system_prompt_file` as `system_prompt` |
| `AgentLogsRepo` | Python + C++ | `agent_logs/<port\|name>.log`, `<name>.jsonl` | append only, never rewritten |
| `HistoryRepo` | C++ | `history.json`, the coordinator's run log | array of run objects, `dump(2)`, no trailing newline |
| `CoordConfigRepo` | Python | `DATA/config/coordinator.json` | read only; schema-checked `coordinator`, `ui` and `rag` sections |
| `StackDefaultsRepo` | Python | `DATA/config/stack-defaults.json` | read only; the one place the ports/prefix/model-dir table is opened |
| `PidfileRepo` | Python | `logs/matrix.pids` | one decimal pid per line; non-pid lines ignored on read |
| `LaunchdRepo` | Python | one plist under `~/Library/LaunchAgents` | caller's text, written atomically |
| `BinaryInstallRepo` | Python | `dist/bin/` (or `MATRIX_BIN_DIR`) | copies a built binary in, keeping mode and mtime |
| `MigrationsRepo` | Python | the pgvector `NNN_*.sql` migrations | read only, in filename order |
| `ExportRepo` | Python | `brewctl rag export` Markdown files | refuses to clobber without `--force`; atomic, keeps the file's mode |

Each repository is one self-contained module. Its Pydantic schema, serialisation and atomic
write all live inside it; there are no shared helper modules. Writes produce the same bytes as
the C++ writers (nlohmann `dump(2)`: 2-space indent and sorted keys). They go through a temp
file, `fsync` and `os.replace`. Schemas check shape only: unknown keys pass through and no
defaults are added.

Errors use built-in exceptions. A missing record raises `FileNotFoundError` or `KeyError`. A
bad name, bad JSON or a schema failure raises `ValueError`. A filesystem failure raises
`OSError`. Each one is logged where it is raised.

## Two implementations, one format

- **Python:** `cari_store/*.py`. Callers are `COMPUTE` and the roster scripts in `ccc_scripts`.
  `matrix-env.sh`, `brewctl` and the scripts put `DATA/` on the import path, and
  `stage-dist.sh` copies the package to `dist/python/cari_store`.
- **C++:** `cpp/cari_store/*.h`, header-only. Callers are the coordinator and the proxy. The
  bash and CMake builds add `DATA/cpp` and `third_party/` to the include path. The headers
  use the bundled `json.hpp` from `third_party/`, so they build without the `COMPUTE` tree.

The paired repos (`Python + C++` above) must stay in step: the same file names, formats,
safe-name rules and error cases. A repo with one implementation has no twin to match.
