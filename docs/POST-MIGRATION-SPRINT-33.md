# Post-migration Sprint 33 — UI streaming via gateway

**After Sprint 32.** All architect SSE modes route through UI nginx `:3000`.

| Stream path | Mode / compat |
|-------------|---------------|
| `POST /api/architect/stream` | flat, pipeline, router, cascade |
| `POST /api/mlx/stream` | MLX compat → architect stream |

RAG ingest default: same-origin `/rag` (was `localhost:8001`).

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make ui-build && make up
make test-ui-stream-gate
```

Also runs after `make test-ui-api-gate` for health-only checks.
