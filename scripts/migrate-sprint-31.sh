#!/usr/bin/env bash
# Sprint 31: SCALE-7 full roster migration sign-off.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-scale7-"*.sh \
         "${DEPLOY}/test/scripts/render-scale7-signoff.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-31.md" <<'MD'
# Post-migration Sprint 31 — SCALE-7 migration sign-off

**Final scale gate:** 13-agent roster + P1/P2 mode matrix + stream coverage.

```bash
export COFISWARM_MODE_EXECUTE_TIMEOUT=600
make test-scale7-gate
make test-scale7-signoff-gate
make test-scale7-stream-signoff
make render-scale7-signoff
```

Produces `docs/MIGRATION-SCALE-SIGNOFF.md` on pass.
MD

git -C "${REPOS}/cofiswarm-deploy" add -A
git -C "${REPOS}/cofiswarm-deploy" commit -m "Sprint 31: SCALE-7 full roster migration sign-off." 2>/dev/null || true
git -C "${REPOS}/cofiswarm-deploy" push origin main 2>/dev/null || true
git -C "$MONO" add docs/sprints/SCALE-7.md docs/POST-MIGRATION-SPRINT-31.md scripts/migrate-sprint-31.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 31: SCALE-7 migration sign-off docs." 2>/dev/null || true

log "Sprint 31 done — SCALE track complete on pass"
