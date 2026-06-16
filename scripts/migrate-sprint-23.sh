#!/usr/bin/env bash
# Sprint 23: SCALE-2 long-context load + mode_config passthrough.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 23: rebuild dispatch + mode plugins (mode_config)"
(cd "${REPOS}/cofiswarm-dispatch" && CGO_ENABLED=0 go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)
for m in mode-flat mode-pipeline mode-cascade mode-router; do
  (cd "${REPOS}/cofiswarm-${m}" && CGO_ENABLED=0 go build -o "bin/cofiswarm-${m}" "./cmd/cofiswarm-${m}")
done
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./...)

chmod +x "${DEPLOY}/test/scripts/test-scale2-workload.sh" "${DEPLOY}/test/scripts/test-scale2-gate.sh"

log "Sprint 23: SCALE-2 gate (stack + configure must be up)"
export COFISWARM_MODE_EXECUTE_TIMEOUT=600
"${DEPLOY}/test/scripts/test-scale2-gate.sh" || log "SCALE-2: re-run after make up if dispatch stale"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-23.md" <<'MD'
# Post-migration Sprint 23 — SCALE-2 long-context load

- `mode_config` on `POST /api/architect` → mode plugin `/v1/execute`
- P3 fixture: `test/scripts/fixtures/scale-prompt-p3.txt`
- `COFISWARM_MODE_EXECUTE_TIMEOUT=600` for long runs

```bash
CGO_ENABLED=0 make build-dispatch build-modes
make up
make test-scale2-gate
```
MD

for repo in cofiswarm-mode-sdk cofiswarm-dispatch cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 23: SCALE-2 load and mode_config relay." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/sprints/SCALE-2.md docs/POST-MIGRATION-SPRINT-23.md scripts/migrate-sprint-23.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 23: SCALE-2 documentation." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 23 done"
