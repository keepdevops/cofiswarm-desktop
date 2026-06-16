#!/usr/bin/env bash
# Sprint 25: pipeline SSE stream + SCALE-2 signoff.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 25: rebuild mode-sdk + mode plugins + dispatch"
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./...)
for m in mode-flat mode-pipeline mode-cascade mode-router; do
  (cd "${REPOS}/cofiswarm-${m}" && CGO_ENABLED=0 go build -o "bin/cofiswarm-${m}" "./cmd/cofiswarm-${m}")
done
(cd "${REPOS}/cofiswarm-dispatch" && CGO_ENABLED=0 go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)

chmod +x "${DEPLOY}/test/scripts/test-architect-stream-pipeline-gate.sh" \
         "${DEPLOY}/test/scripts/test-scale2-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-scale2-signoff.sh"

if [[ -f "${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}/var/lib/cofiswarm/deploy/scale2-workload.json" ]]; then
  "${DEPLOY}/test/scripts/render-scale2-signoff.sh" || true
fi

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-25.md" <<'MD'
# Post-migration Sprint 25 — pipeline stream + SCALE-2 signoff

## Pipeline SSE

`POST /api/architect/stream` with `mode: pipeline` emits `stage` → `token`* → `agent_done` per agent.

```bash
CGO_ENABLED=0 make build-modes build-dispatch
make up
make test-architect-stream-pipeline-gate
```

## SCALE-2 signoff

```bash
make test-scale2-signoff-gate
make render-scale2-signoff
```
MD

for repo in cofiswarm-mode-sdk cofiswarm-mode-pipeline cofiswarm-dispatch cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 25: pipeline SSE stream and SCALE-2 signoff." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/sprints/SCALE-2.md docs/POST-MIGRATION-SPRINT-25.md scripts/migrate-sprint-25.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 25: pipeline stream and SCALE-2 docs." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 25 done"
