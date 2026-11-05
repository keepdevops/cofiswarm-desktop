# Configuration

## Swarm config files

| File | Tracked | Purpose |
|------|---------|---------|
| `ccc_config/coordinator.json` | yes | Coordinator modes, presets, RAG defaults |
| `ccc_config/agents/*.json` | yes | Per-agent source of truth |
| `swarm-config.template.json` | yes | MS-68 starter template (safe defaults) |
| `swarm-config.json` | no (gitignored) | Runtime monolith read by C++ coordinator |
| `public/swarm-config.json` | no | UI static copy from build script |

## MS-68 migration (local setup)

1. **Generate it from the per-agent files** (if you have no `swarm-config.json`, or after editing them):

   ```bash
   python3 ccc_scripts/build_swarm_config.py
   ```

2. **Coordinator fallback order** (file path only; env service unchanged):
   - Path from `--config` (default `swarm-config.json`)
   - Else readable `./swarm-config.json`
   - Else `swarm-config.template.json` if one exists. None ships, so the coordinator normally reports that no config was found

`MATRIX_SWARM_CONFIG_SERVICE` skips this fallback.

## MS-68 agent fields (MLX memory foundation)

Optional per-agent keys (defaults preserve existing HTTP dispatch):

| Field | Default | Values |
|-------|---------|--------|
| `dispatch` | `http` | `http`, `inproc` / `inprocess`, `auto` |
| `quant` | (empty → `default` in registry) | e.g. `4bit`, `8bit` |
| `use_flash_attention` | `false` | bool — stub until Phase 2 |
| `inference_backend` | `""` | `auto`, `llama_metal`, `python_mlx` (Cycle 1 routing) |

`inprocess` in JSON is normalized to `inproc` for MS-161 in-process MLX routes.

## Related docs

- [SETUP.md](./xxxxx/SETUP.md) — full install and launch
- [BACKEND_ROUTING.md](./BACKEND_ROUTING.md) — `inference_backend` / `MATRIX_BACKEND_ROUTING`
- [model-management.md](./model-management.md) — MS-161 `dispatch: inproc`
- [sprints/ms-68-sprint.md](./xxxxx/sprints/ms-68-sprint.md) — sprint tracker
