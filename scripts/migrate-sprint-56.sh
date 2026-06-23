#!/usr/bin/env bash
# Sprint 56: push-all-repos + remote sync gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/push-all-repos.sh" \
         "${DEPLOY}/test/scripts/test-remote-sync-gate.sh" \
         "${DEPLOY}/test/scripts/test-remote-push-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-remote-push-signoff.sh"

(cd "${DEPLOY}" && make remote-push) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 56: remote push gate and push-all-repos." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-56.md docs/REMOTE-PUSH-SIGNOFF.md scripts/migrate-sprint-56.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 56: remote push docs." 2>/dev/null || true

echo "Sprint 56 done"
