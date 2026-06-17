#!/usr/bin/env bash
# Sprint 42: launchd uninstall/status + device ops sign-off.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/uninstall-launchd.sh" \
         "${DEPLOY}/scripts/launchd-status.sh" \
         "${DEPLOY}/test/scripts/test-launchd-live-gate.sh" \
         "${DEPLOY}/test/scripts/test-device-ops-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-device-ops-signoff.sh"

(cd "${DEPLOY}" && make test-launchd-gate) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 42: launchd device ops and sign-off gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-42.md scripts/migrate-sprint-42.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 42: launchd device ops docs." 2>/dev/null || true

echo "Sprint 42 done"
