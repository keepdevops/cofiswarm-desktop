#!/usr/bin/env bash
# Sprint 28: fix cascade synth lookup + SCALE-4 gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 28: rebuild mode-sdk + all mode plugins"
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./...)
for m in mode-flat mode-pipeline mode-cascade mode-router; do
  (cd "${REPOS}/cofiswarm-${m}" && CGO_ENABLED=0 go build -o "bin/cofiswarm-${m}" "./cmd/cofiswarm-${m}")
done

chmod +x "${DEPLOY}/test/scripts/test-scale4-"*.sh \
         "${DEPLOY}/test/scripts/render-scale4-signoff.sh" \
         "${DEPLOY}/test/scripts/test-architect-stream-cascade-gate.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-28.md" <<'MD'
# Post-migration Sprint 28 — cascade synth fix + SCALE-4

**Fix:** cascade stream resolves synthesizer from full roster (not `mode_config.agents` filter).

```bash
CGO_ENABLED=0 make build-modes
make up
make test-architect-stream-cascade-gate
export COFISWARM_MODE_EXECUTE_TIMEOUT=600
make test-scale4-gate
make test-scale4-signoff-gate
make render-scale4-signoff
```
MD

for repo in cofiswarm-mode-sdk cofiswarm-mode-flat cofiswarm-mode-pipeline cofiswarm-mode-cascade cofiswarm-mode-router cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 28: cascade synth roster fix and SCALE-4 gate." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/sprints/SCALE-4.md docs/sprints/SCALE-5.md docs/POST-MIGRATION-SPRINT-28.md scripts/migrate-sprint-28.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 28: SCALE-4 gate docs." 2>/dev/null || true

log "Sprint 28 done"
