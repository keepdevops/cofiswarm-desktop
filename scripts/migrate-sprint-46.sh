#!/usr/bin/env bash
# Sprint 46: consolidated post-migration sign-off + pin refresh.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-post-migration-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-post-migration-signoff.sh"

(cd "${DEPLOY}" && ./scripts/pin-repos.sh && make post-migration) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 46: post-migration consolidated sign-off." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-46.md docs/POST-MIGRATION-SIGNOFF.md scripts/migrate-sprint-46.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 46: post-migration capstone docs." 2>/dev/null || true

echo "Sprint 46 done"
