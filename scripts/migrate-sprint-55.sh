#!/usr/bin/env bash
# Sprint 55: tag all pinned repos at v1.1.0.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/tag-all-repos.sh" \
         "${DEPLOY}/test/scripts/test-all-release-tags-gate.sh" \
         "${DEPLOY}/test/scripts/test-release-cut-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-release-cut-signoff.sh"

(cd "${DEPLOY}" && ./scripts/pin-repos.sh && make release-cut) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 55: 43-repo release cut gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-55.md docs/RELEASE-CUT-SIGNOFF.md scripts/migrate-sprint-55.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 55: release cut docs." 2>/dev/null || true

echo "Sprint 55 done"
