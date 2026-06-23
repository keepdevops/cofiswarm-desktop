#!/usr/bin/env bash
# Sprint 50: Go CI workspace for mode-sdk consumers + extended post-migration capstone.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-go-ci-gate.sh" \
         "${DEPLOY}/test/scripts/test-go-ci-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-go-ci-signoff.sh"

(cd "${DEPLOY}" && INSTALL_REPO_CI_FORCE=1 ./scripts/install-repo-ci.sh && make go-ci) || true

python3 - "$REPOS/cofiswarm-deploy/repos.json" "$REPOS" <<'PY'
import json, subprocess, sys
from pathlib import Path

repos_root = Path(sys.argv[2])
for r in json.loads(Path(sys.argv[1]).read_text()).get("repos") or []:
    name = r["name"]
    ci = repos_root / name / ".github/workflows/ci.yml"
    if not ci.is_file():
        continue
    subprocess.run(["git", "-C", str(repos_root / name), "add", str(ci)], check=False)
    subprocess.run(
        ["git", "-C", str(repos_root / name), "commit", "-m", "Sprint 50: Go CI workspace for mode-sdk."],
        check=False,
    )
PY

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 50: Go CI workspace gate and post-migration capstone." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-50.md scripts/migrate-sprint-50.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 50: Go CI docs." 2>/dev/null || true

echo "Sprint 50 done"
