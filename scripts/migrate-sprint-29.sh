#!/usr/bin/env bash
# Sprint 29: SCALE-5 extended concurrent load gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-scale5-"*.sh \
         "${DEPLOY}/test/scripts/render-scale5-signoff.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-29.md" <<'MD'
# Post-migration Sprint 29 — SCALE-5 extended load

**Load sprint:** 3× concurrent cascade + 4-way mixed-mode burst on P2.

```bash
export COFISWARM_MODE_EXECUTE_TIMEOUT=600
make test-scale5-gate
make test-scale5-signoff-gate
make render-scale5-signoff
```
MD

git -C "${REPOS}/cofiswarm-deploy" add -A
git -C "${REPOS}/cofiswarm-deploy" commit -m "Sprint 29: SCALE-5 extended concurrent load gate." 2>/dev/null || true
git -C "${REPOS}/cofiswarm-deploy" push origin main 2>/dev/null || true
git -C "$MONO" add docs/sprints/SCALE-5.md docs/sprints/SCALE-6.md docs/POST-MIGRATION-SPRINT-29.md scripts/migrate-sprint-29.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 29: SCALE-5 gate docs." 2>/dev/null || true

log "Sprint 29 done"
