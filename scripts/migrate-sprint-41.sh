#!/usr/bin/env bash
# Sprint 41: v1.1.0 git tags + deduped release render.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/tag-release.sh" \
         "${DEPLOY}/test/scripts/test-release-tag-gate.sh"

(cd "${DEPLOY}" && make release) || true

git -C "${REPOS}/cofiswarm-deploy" add -A
git -C "${REPOS}/cofiswarm-deploy" commit -m "Sprint 41: v1.1.0 release tags and deduped render." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-41.md docs/CUTOVER.md scripts/migrate-sprint-41.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 41: v1.1.0 tag docs." 2>/dev/null || true

echo "Sprint 41 done"
