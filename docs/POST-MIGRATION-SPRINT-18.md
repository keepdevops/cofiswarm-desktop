# Post-migration Sprint 18 — configure API

| Route | Service | Port |
|-------|---------|------|
| `POST /api/configure` | cofiswarm-configure | 8017 |
| `GET /api/configure/status` | cofiswarm-configure | 8017 |

Spawns `llama-server` per port group when `MATRIX_LLAMA_SERVER` is set.

```bash
export MATRIX_LLAMA_SERVER=/path/to/llama-server
make up
curl http://127.0.0.1:3000/api/configure/status
```
