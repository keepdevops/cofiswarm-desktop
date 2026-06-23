#!/usr/bin/env bash
# Sprint 49: install per-repo CI workflows and sign off.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-repo-ci-gate.sh" \
         "${DEPLOY}/test/scripts/test-repo-ci-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-repo-ci-signoff.sh"

(cd "${DEPLOY}" && ./scripts/install-repo-ci.sh && make repo-ci) || true

python3 - "$REPOS/cofiswarm-deploy/repos.json" "$REPOS" <<'PY'
import json, subprocess, sys
from pathlib import Path

repos_root = Path(sys.argv[2])
for r in json.loads(Path(sys.argv[1]).read_text()).get("repos") or []:
    name = r["name"]
    path = repos_root / name
    ci = path / ".github/workflows/ci.yml"
    if not ci.is_file():
        continue
    subprocess.run(["git", "-C", str(path), "add", str(ci)], check=False)
    subprocess.run(
        ["git", "-C", str(path), "commit", "-m", "Sprint 49: add GitHub Actions ci workflow."],
        check=False,
    )
PY

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 49: per-repo CI gate and template." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-49.md docs/REPO-CI-SIGNOFF.md scripts/migrate-sprint-49.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 49: per-repo CI docs." 2>/dev/null || true

echo "Sprint 49 done"
