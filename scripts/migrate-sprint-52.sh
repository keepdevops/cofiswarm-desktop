#!/usr/bin/env bash
# Sprint 52: published mode-sdk CI (GOPRIVATE) + restore deploy static-gates workflow.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

export GOPRIVATE=github.com/keepdevops/*
export GONOSUMDB=github.com/keepdevops/*
for m in mode-flat mode-pipeline mode-cascade mode-router; do
  (cd "${REPOS}/cofiswarm-${m}" && GOWORK=off go mod tidy) || true
  git -C "${REPOS}/cofiswarm-${m}" add go.mod go.sum 2>/dev/null || git -C "${REPOS}/cofiswarm-${m}" add go.mod
  git -C "${REPOS}/cofiswarm-${m}" commit -m "Sprint 52: go.sum for published mode-sdk v0.1.0." 2>/dev/null || true
done

(cd "${DEPLOY}" && INSTALL_REPO_CI_FORCE=1 ./scripts/install-repo-ci.sh && make go-ci) || true

python3 - "$REPOS/cofiswarm-deploy/repos.json" "$REPOS" <<'PY'
import json, subprocess, sys
from pathlib import Path

repos_root = Path(sys.argv[2])
for r in json.loads(Path(sys.argv[1]).read_text()).get("repos") or []:
    name = r["name"]
    if name == "cofiswarm-deploy":
        continue
    ci = repos_root / name / ".github/workflows/ci.yml"
    if not ci.is_file():
        continue
    subprocess.run(["git", "-C", str(repos_root / name), "add", str(ci)], check=False)
    subprocess.run(
        ["git", "-C", str(repos_root / name), "commit", "-m", "Sprint 52: GOPRIVATE published mode-sdk CI."],
        check=False,
    )
PY

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 52: published Go module CI template." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-52.md scripts/migrate-sprint-52.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 52: published Go CI docs." 2>/dev/null || true

echo "Sprint 52 done"
