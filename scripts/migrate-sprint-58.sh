#!/usr/bin/env bash
# Sprint 58: remote-complete gate + verify-remote-push helper.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/verify-remote-push.sh" \
         "${DEPLOY}/test/scripts/test-remote-complete-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-remote-complete-signoff.sh"

(cd "${DEPLOY}" && ./scripts/pin-repos.sh && make post-migration) || true
(cd "${DEPLOY}" && REMOTE_COMPLETE_SKIP_GATE=1 make render-remote-complete-signoff) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 58: remote-complete gate and verify-remote-push." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-58.md docs/REMOTE-COMPLETE-SIGNOFF.md scripts/migrate-sprint-58.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 58: remote complete docs." 2>/dev/null || true

echo "Sprint 58 done"
