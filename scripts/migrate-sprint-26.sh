#!/usr/bin/env bash
# Sprint 26: router SSE stream + SCALE-3 load gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 26: rebuild mode-sdk + mode-router + modes"
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./...)
for m in mode-flat mode-pipeline mode-router mode-cascade; do
  (cd "${REPOS}/cofiswarm-${m}" && CGO_ENABLED=0 go build -o "bin/cofiswarm-${m}" "./cmd/cofiswarm-${m}")
done
(cd "${REPOS}/cofiswarm-dispatch" && CGO_ENABLED=0 go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)

chmod +x "${DEPLOY}/test/scripts/test-architect-stream-router-gate.sh" \
         "${DEPLOY}/test/scripts/test-scale3-workload.sh" \
         "${DEPLOY}/test/scripts/test-scale3-gate.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-26.md" <<'MD'
# Post-migration Sprint 26 — router stream + SCALE-3

```bash
CGO_ENABLED=0 make build-modes build-dispatch
make up
make test-architect-stream-router-gate
export COFISWARM_MODE_EXECUTE_TIMEOUT=600
make test-scale3-gate
```
MD

for repo in cofiswarm-mode-sdk cofiswarm-mode-router cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 26: router SSE stream and SCALE-3 load gate." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/sprints/SCALE-3.md docs/POST-MIGRATION-SPRINT-26.md scripts/migrate-sprint-26.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 26: SCALE-3 and router stream docs." 2>/dev/null || true

log "Sprint 26 done"
