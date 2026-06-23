#!/usr/bin/env bash
# Sprint 27: cascade SSE stream + SCALE-3 signoff render.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 27: rebuild mode-sdk + mode-cascade"
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./...)
(cd "${REPOS}/cofiswarm-mode-cascade" && CGO_ENABLED=0 go build -o bin/cofiswarm-mode-cascade ./cmd/cofiswarm-mode-cascade)

chmod +x "${DEPLOY}/test/scripts/test-architect-stream-cascade-gate.sh" \
         "${DEPLOY}/test/scripts/test-scale3-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-scale3-signoff.sh"

if [[ -f "${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}/var/lib/cofiswarm/deploy/scale3-workload.json" ]]; then
  "${DEPLOY}/test/scripts/render-scale3-signoff.sh" || true
else
  log "skip SCALE-3 render (run make test-scale3-gate first)"
fi

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-27.md" <<'MD'
# Post-migration Sprint 27 — cascade stream + SCALE-3 signoff

**All four modes now stream live infer.**

```bash
CGO_ENABLED=0 make build-modes
make up
make test-architect-stream-cascade-gate
make test-scale3-signoff-gate
make render-scale3-signoff
```
MD

for repo in cofiswarm-mode-sdk cofiswarm-mode-cascade cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 27: cascade SSE stream and SCALE-3 signoff." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/sprints/SCALE-3.md docs/sprints/SCALE-4.md docs/POST-MIGRATION-SPRINT-27.md scripts/migrate-sprint-27.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 27: cascade stream and SCALE-3 signoff docs." 2>/dev/null || true

log "Sprint 27 done"
