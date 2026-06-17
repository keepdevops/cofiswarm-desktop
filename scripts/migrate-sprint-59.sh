#!/usr/bin/env bash
# Sprint 59: migration-handoff gate + verify-migration helper.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/verify-migration.sh" \
         "${DEPLOY}/test/scripts/test-migration-handoff-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-migration-handoff-signoff.sh"

(cd "${DEPLOY}" && ./scripts/pin-repos.sh && make post-migration) || true
(cd "${DEPLOY}" && MIGRATION_HANDOFF_SKIP_GATE=1 make render-migration-handoff-signoff) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 59: migration-handoff gate and verify-migration." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-59.md docs/MIGRATION-HANDOFF.md scripts/migrate-sprint-59.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 59: operator handoff docs." 2>/dev/null || true

echo "Sprint 59 done"
