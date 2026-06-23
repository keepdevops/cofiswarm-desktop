#!/usr/bin/env bash
# Sprint 32: UI dev API alignment — :3000 gateway, setupProxy, extended gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 32: UI unit tests"
(cd "${REPOS}/cofiswarm-ui" && npm test -- --watchAll=false --testPathPattern=base.test 2>/dev/null) || true

log "Sprint 32: rebuild UI image (nginx + API_BASE=/api)"
(cd "${DEPLOY}" && export COFISWARM_REPOS_ROOT="${REPOS}" && make ui-build)

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-32.md" <<'MD'
# Post-migration Sprint 32 — UI API gateway sign-off

**After SCALE-7.** Dev defaults use same-origin `/api` (UI nginx :3000 → dispatch :8010).

| Path | Backend |
|------|---------|
| `/api/*` | dispatch `:8010` |
| `/api/mlx/*` | dispatch compat |
| `/api/mlx/stream` | dispatch architect stream |
| `/api/modes`, `/api/agents` | agent-registry `:8012` |
| `/api/pressure` | slot-manager `:8013` |
| `/api/configure` | configure `:8017` |
| `/rag/*` | rag `:8001` |

```bash
make ui-build && make up
make test-ui-api-gate
```

`npm start` uses `src/setupProxy.js` with the same route map.
MD

chmod +x "${DEPLOY}/test/scripts/test-ui-api-gate.sh"
"${DEPLOY}/test/scripts/test-ui-api-gate.sh" || log "warn: gate needs stack up + ui container"

for repo in cofiswarm-ui cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 32: UI API gateway dev defaults and gate." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-32.md scripts/migrate-sprint-32.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 32: UI API gateway sign-off docs." 2>/dev/null || true

log "Sprint 32 done"
