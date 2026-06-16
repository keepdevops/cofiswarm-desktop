#!/usr/bin/env bash
# Sprint 30: SCALE-6 MLX TurboQuant pilot gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-scale6-"*.sh \
         "${DEPLOY}/test/scripts/render-scale6-signoff.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-30.md" <<'MD'
# Post-migration Sprint 30 — SCALE-6 MLX pilot

**TurboQuant lane:** mlx-scout 4bit on :8083 — roster audit + direct infer + dual concurrent.

```bash
export COFISWARM_MODE_EXECUTE_TIMEOUT=600
make test-scale6-gate
make test-scale6-signoff-gate
make render-scale6-signoff
```

Ensure mlx-scout is listening on :8083 before running the gate.
MD

git -C "${REPOS}/cofiswarm-deploy" add -A
git -C "${REPOS}/cofiswarm-deploy" commit -m "Sprint 30: SCALE-6 MLX TurboQuant pilot gate." 2>/dev/null || true
git -C "${REPOS}/cofiswarm-deploy" push origin main 2>/dev/null || true
git -C "$MONO" add docs/sprints/SCALE-6.md docs/sprints/SCALE-7.md docs/POST-MIGRATION-SPRINT-30.md scripts/migrate-sprint-30.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 30: SCALE-6 MLX pilot docs." 2>/dev/null || true

log "Sprint 30 done"
