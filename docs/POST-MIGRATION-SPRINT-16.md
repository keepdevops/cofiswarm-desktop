# Post-migration Sprint 16 — UI API gateway

| Path | Backend |
|------|---------|
| `/api/architect*`, `/api/history*`, compat routes | dispatch `:8010` |
| `/api/modes`, `/api/agents` | agent-registry `:8012` |
| `/api/pressure` | slot-manager `:8013` |
| `/api/orchestrate*` | orchestrate `:3003` |
| `/rag/*` | rag `:8001` |
| `/api/mlx/stream` | dispatch architect stream |

```bash
make ui-build && make up
make test-ui-api-gate
```

After dispatch rebuild, `make up` auto-restarts if the binary is newer than the pid file.
