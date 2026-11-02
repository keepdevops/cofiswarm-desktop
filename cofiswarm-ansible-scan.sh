#!/bin/bash
# Full vulnerability audit of a Cofiswarm Desktop production install:
#   1. on the Mac: inventory what the container cannot see (bundled dylibs,
#      vendored C++ headers, llama.cpp, node/python, macOS Python resolution)
#   2. in workspace-scanner: Syft SBOMs + Trivy/Grype scans of every area,
#      gated on HIGH/CRITICAL (see scan_payload.yml)
# Extra args go to ansible-playbook, e.g. -e severities=CRITICAL
# Scanner DBs are cached on the host so they are not re-downloaded every run.
set -euo pipefail
cd "$(dirname "$0")"

python3 ccc_scripts/scan/inventory_host.py

# Build the scanner image on first use (rebuild by hand to refresh the tools:
# docker build -t workspace-scanner ccc_docker/scanner)
if ! docker image inspect workspace-scanner >/dev/null 2>&1; then
  echo "[scan] building workspace-scanner image (first run)" >&2
  docker build -t workspace-scanner ccc_docker/scanner
fi

mkdir -p "$HOME/.cache/trivy" "$HOME/.cache/grype"
tty_flag=""
[ -t 0 ] && tty_flag="-it"
docker run --rm $tty_flag \
  -v "$(pwd)":/workspace \
  -v "$HOME/.cache/trivy":/root/.cache/trivy \
  -v "$HOME/.cache/grype":/root/.cache/grype \
  workspace-scanner -c "ansible-playbook -i localhost, scan_payload.yml $*"
