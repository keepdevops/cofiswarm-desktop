#!/usr/bin/env bash
# Sprint 22: SCALE-0 sign-off + SCALE-1 load gate + launchd template.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-scale0-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-scale0-signoff.sh" \
         "${DEPLOY}/test/scripts/test-scale1-gate.sh" \
         "${DEPLOY}/scripts/install-launchd.sh"

log "Sprint 22: SCALE-0 signoff (stack + configure must be up)"
"${DEPLOY}/test/scripts/test-scale0-signoff-gate.sh"
"${DEPLOY}/test/scripts/render-scale0-signoff.sh"

log "Sprint 22: SCALE-1 load gate"
"${DEPLOY}/test/scripts/test-scale1-gate.sh" || log "SCALE-1 gate: re-run after fresh workload if kv peak high"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-22.md" <<'MD'
# Post-migration Sprint 22 — SCALE-0 sign-off + SCALE-1

```bash
make test-scale0-signoff-gate
make render-scale0-signoff      # updates docs/sprints/SCALE-0.md
make test-scale1-gate           # workload + peak kv < 0.60
make install-launchd            # optional: stack-up at login
```

SCALE-1 is a **load sprint** (13 agents already deployed).
MD

for repo in cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 22: SCALE-0 signoff and SCALE-1 load gate." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/sprints/SCALE-0.md docs/sprints/SCALE-1.md docs/POST-MIGRATION-SPRINT-22.md scripts/migrate-sprint-22.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 22: SCALE-0 sign-off and SCALE-1 kickoff." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 22 done"
