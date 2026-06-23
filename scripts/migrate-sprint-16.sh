#!/usr/bin/env bash
# Sprint 16: UI API gateway — nginx multi-backend + dispatch compat + rag/orchestrate sidecars.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 16: rebuild cofiswarm-dispatch (compat routes)"
(cd "${REPOS}/cofiswarm-dispatch" && CGO_ENABLED=0 go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)

log "Sprint 16: UI gateway nginx + Docker image"
(cd "${DEPLOY}" && export COFISWARM_REPOS_ROOT="${REPOS}" && make ui-build)

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-16.md" <<'MD'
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
./test/scripts/test-ui-api-gate.sh
```
MD

log "Sprint 16: gate"
"${DEPLOY}/test/scripts/test-ui-api-gate.sh"

for repo in cofiswarm-dispatch cofiswarm-ui; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 16: UI API gateway routes and compat handlers." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "${DEPLOY}" add scripts/stack-up.sh test/scripts/test-ui-api-gate.sh Makefile 2>/dev/null || true
git -C "${DEPLOY}" commit -m "Sprint 16: stack-up rag/orchestrate + UI API gate." 2>/dev/null || true
git -C "${DEPLOY}" push origin main 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-16.md scripts/migrate-sprint-16.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 16: document UI API gateway." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 16 done"
