#!/bin/bash
# Full vulnerability audit of a Cofiswarm Desktop production install:
#   0. (--build) rebuild dist/ from the current checkout with build-dist.sh
#   1. on the Mac: inventory what the container cannot see (bundled dylibs,
#      vendored C++ headers, llama.cpp, node/python, macOS Python resolution)
#   2. Linux: build the stack in a scan-linux container per arch (the way
#      install-linux.sh builds it on a customer box); Ansible inventories each
#      one, and every real host listed in scan_inventory.ini, over SSH
#   3. in workspace-scanner: Syft SBOMs + Trivy/Grype scans of every area,
#      gated on HIGH/CRITICAL (see scan_payload.yml)
#
#   ./cofiswarm-ansible-scan.sh [--build] [--linux-arch ARCH]... [ansible-playbook args...]
#     --build            rebuild dist/ first (the stack must be down: build-dist.sh
#                        wipes dist/, which the running stack executes from)
#     --linux-arch ARCH  arm64 (default) and/or amd64. amd64 builds under
#                        emulation on Apple Silicon: slow the first time, then
#                        cached until the installer or sources change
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
linux_arches=()
while [ $# -gt 0 ]; do
  case "$1" in
    --build) build=1 ;;
    --linux-arch)
      case "${2:-}" in
        arm64|amd64) linux_arches+=("$2") ;;
        *) echo "[scan] ERROR: --linux-arch takes arm64 or amd64, got '${2:-}'" >&2; exit 2 ;;
      esac
      shift ;;
    -h|--help) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) playbook_args+=("$1") ;;
  esac
  shift
done
[ ${#linux_arches[@]} -gt 0 ] || linux_arches=(arm64)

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

# Build the scanner image on first use, or when it predates the docker CLI the
# Linux play needs (rebuild by hand to refresh the tools:
# docker build -t workspace-scanner ccc_docker/scanner)
if ! docker run --rm --entrypoint sh workspace-scanner -c 'command -v docker' >/dev/null 2>&1; then
  echo "[scan] building workspace-scanner image" >&2
  docker build -t workspace-scanner ccc_docker/scanner
fi

# Linux targets: one container per arch, built from the checkout's tracked files
# (tests, dist/ and node_modules are untracked, so they never enter the image).
# Removed on exit, whatever happens.
linux_containers=()
cleanup_linux() {
  [ ${#linux_containers[@]} -eq 0 ] || docker rm -f "${linux_containers[@]}" >/dev/null 2>&1 \
    || echo "[scan] WARNING: could not remove ${linux_containers[*]}" >&2
}
trap cleanup_linux EXIT
rm -rf build_reports/linux
mkdir -p build_reports/linux
inv=build_reports/linux/targets.ini
echo "[linux_targets]" > "$inv"
for arch in "${linux_arches[@]}"; do
  image="cofiswarm-desktop/scan-linux:$arch" name="cofiswarm-scan-linux-$arch"
  echo "[scan] building the Linux $arch install ($image)" >&2
  git ls-files -z --cached --others --exclude-standard \
    | while IFS= read -r -d '' f; do [ -e "$f" ] && printf '%s\0' "$f"; done \
    | tar --null -T - -cf - \
    | docker build --platform "linux/$arch" -f ccc_docker/scan-linux/Dockerfile -t "$image" - \
    || { echo "[scan] ERROR: building the Linux $arch install failed" >&2; exit 1; }
  docker rm -f "$name" >/dev/null 2>&1 || true   # a leftover from an interrupted run
  docker run -d --name "$name" --platform "linux/$arch" "$image" >/dev/null \
    || { echo "[scan] ERROR: cannot start $name" >&2; exit 1; }
  linux_containers+=("$name")
  echo "container-$arch ansible_connection=community.docker.docker ansible_host=$name" \
       "ansible_python_interpreter=/usr/bin/python3 cofiswarm_repo=/src" >> "$inv"
done

# Real Linux installs (CUDA builds included) come from scan_inventory.ini - see
# scan_inventory.example.ini. Ansible reaches them over SSH with ~/.ssh (read-only).
inv_args=(-i localhost, -i "$inv")
ssh_mount=()
if [ -f scan_inventory.ini ]; then
  echo "[scan] adding the hosts in scan_inventory.ini" >&2
  inv_args+=(-i scan_inventory.ini)
  ssh_mount=(-v "$HOME/.ssh":/ssh-host:ro)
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
# ssh refuses keys owned by another uid, as a bind mount from the Mac is: copy
# them into place with root ownership and private modes first.
ssh_setup=""
[ ${#ssh_mount[@]} -eq 0 ] || ssh_setup='cp -R /ssh-host /root/.ssh && chmod 700 /root/.ssh && chmod 600 /root/.ssh/* &&'
# The docker socket lets Ansible's docker connection reach the scan-linux containers.
docker run --rm $tty_flag \
  -v "$(pwd)":/workspace \
  -v /var/run/docker.sock:/var/run/docker.sock \
  ${ssh_mount[@]+"${ssh_mount[@]}"} \
  -v "$HOME/.cache/trivy":/root/.cache/trivy \
  -v "$HOME/.cache/grype":/root/.cache/grype \
  workspace-scanner -c "$ssh_setup ansible-playbook$(printf ' %q' "${inv_args[@]}") scan_payload.yml -e expected_commit=$head_commit$quoted_args"
