#!/bin/bash
# Full vulnerability audit of a Cofiswarm Desktop production install:
#   0. (--build) rebuild dist/ from the current checkout with build-dist.sh
#   1. on the Mac: inventory what the container cannot see (bundled dylibs,
#      vendored C++ headers, llama.cpp, node/python, macOS Python resolution)
#   2. in workspace-scanner: Syft SBOMs + Trivy/Grype scans of every area,
#      gated on HIGH/CRITICAL (see scan_payload.yml)
#
#   ./cofiswarm-ansible-scan.sh [--build] [ansible-playbook args...]
#     --build   rebuild dist/ first (the stack must be down: build-dist.sh
#               wipes dist/, which the running stack executes from)
#   e.g. -e severities=CRITICAL, or -e allow_stale_dist=true to scan a dist/
#   that was not built from the current commit.
#
# The playbook refuses a dist/ whose BUILD_INFO.json is not a clean build of
# HEAD, so a clean result always describes the code that is checked out.
# Scanner DBs are cached on the host so they are not re-downloaded every run.
set -euo pipefail
cd "$(dirname "$0")"

build=0
playbook_args=()
for arg in "$@"; do
  case "$arg" in
    --build) build=1 ;;
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) playbook_args+=("$arg") ;;
  esac
done

if [ "$build" = 1 ]; then
  # dist/bin/proxy and coordinator run from dist/; wiping it under them breaks
  # the stack. Refuse rather than stop the user's stack behind their back.
  if pgrep -f "$(pwd)/dist/bin/(proxy|coordinator)" >/dev/null; then
    echo "[scan] ERROR: the stack is running from dist/ - stop it first" \
         "(./ccc_scripts/brewctl down), then re-run with --build." >&2
    exit 1
  fi
  echo "[scan] rebuilding dist/ (build-dist.sh)" >&2
  bash ccc_scripts/build-dist.sh
fi

head_commit=$(git rev-parse HEAD) || { echo "[scan] ERROR: not a git checkout" >&2; exit 1; }

python3 ccc_scripts/scan/inventory_host.py

# Build the scanner image on first use (rebuild by hand to refresh the tools:
# docker build -t workspace-scanner ccc_docker/scanner)
if ! docker image inspect workspace-scanner >/dev/null 2>&1; then
  echo "[scan] building workspace-scanner image (first run)" >&2
  docker build -t workspace-scanner ccc_docker/scanner
fi

# The RAG store image is built locally (ccc_docker/pgvector), so the container
# cannot pull it: build it from the repo's Dockerfile and hand it over as a tar.
# --build also refreshes its base layers (--pull).
mkdir -p build_reports
pg_compose=(docker compose -f ccc_docker/pgvector/docker-compose.yml -p "${RAG_PG_PROJECT:-matrix-rag}")
pg_build_args=()
[ "$build" = 1 ] && pg_build_args=(--pull)
"${pg_compose[@]}" build ${pg_build_args[@]+"${pg_build_args[@]}"} pgvector \
  || { echo "[scan] ERROR: building the pgvector image failed" >&2; exit 1; }
pg_image=$("${pg_compose[@]}" config --images pgvector) \
  || { echo "[scan] ERROR: cannot resolve the pgvector image name" >&2; exit 1; }
docker save "$pg_image" -o build_reports/pgvector-image.tar \
  || { echo "[scan] ERROR: docker save $pg_image failed" >&2; exit 1; }

# bash -c takes one string: quote each forwarded arg so spaces survive
quoted_args=""
if [ ${#playbook_args[@]} -gt 0 ]; then
  quoted_args=$(printf ' %q' "${playbook_args[@]}")
fi

mkdir -p "$HOME/.cache/trivy" "$HOME/.cache/grype"
tty_flag=""
[ -t 0 ] && tty_flag="-it"
docker run --rm $tty_flag \
  -v "$(pwd)":/workspace \
  -v "$HOME/.cache/trivy":/root/.cache/trivy \
  -v "$HOME/.cache/grype":/root/.cache/grype \
  workspace-scanner -c "ansible-playbook -i localhost, scan_payload.yml -e expected_commit=$head_commit$quoted_args"
