#!/usr/bin/env bash
# Sprint 18: /api/configure → cofiswarm-launcher configure API (:8017) + llama-server spawn.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 18: build cofiswarm-configure"
(cd "${REPOS}/cofiswarm-launcher" && CGO_ENABLED=0 make build test)

log "Sprint 18: rebuild dispatch (remove configure stub)"
(cd "${REPOS}/cofiswarm-dispatch" && CGO_ENABLED=0 go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)

log "Sprint 18: rebuild UI nginx routes"
(cd "${DEPLOY}" && export COFISWARM_REPOS_ROOT="${REPOS}" && make ui-build)

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-18.md" <<'MD'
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
MD

log "Sprint 18 done"
