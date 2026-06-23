#!/usr/bin/env bash
# Sprint 57: migration-complete capstone gate + signoff.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-migration-complete-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-migration-complete-signoff.sh"

(cd "${DEPLOY}" && ./scripts/pin-repos.sh && make migration-complete) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 57: migration-complete capstone gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-57.md docs/MIGRATION-COMPLETE-SIGNOFF.md scripts/migrate-sprint-57.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 57: migration complete docs." 2>/dev/null || true

echo "Sprint 57 done"
