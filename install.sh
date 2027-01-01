#!/usr/bin/env bash
# Cofiswarm Desktop — download the latest (or tagged) release dist tarball from
# keepdevops/cofiswarm-desktop and run its bundled install.sh.
#
# Usage:
#   ./install.sh
#   ./install.sh --tag v2.1.4 --dir ~/apps/cofiswarm --no-python --no-docker
#   curl -fsSL https://raw.githubusercontent.com/keepdevops/cofiswarm-desktop/main/install.sh | bash
set -euo pipefail

REPO="keepdevops/cofiswarm-desktop"
API_BASE="https://api.github.com/repos/${REPO}"
DOWNLOAD_BASE="https://github.com/${REPO}/releases/download"

INSTALL_DIR="$(pwd)"
TAG=""
DOWNLOAD_ONLY=0
PASS_ARGS=()

usage() {
  sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Flags:
  --dir DIR          Parent directory for the extracted dist/ (default: cwd)
  --tag TAG          Release tag (default: latest non-draft release)
  --download-only    Extract the tarball, do not run dist/install.sh
  --no-python        Passed to dist/install.sh
  --no-docker        Passed to dist/install.sh
  --python BIN       Passed to dist/install.sh
  -h, --help         Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)
      shift
      INSTALL_DIR="${1:?--dir needs a directory}"
      ;;
    --tag)
      shift
      TAG="${1:?--tag needs a tag name}"
      ;;
    --download-only) DOWNLOAD_ONLY=1 ;;
    --no-python|--no-docker) PASS_ARGS+=("$1") ;;
    --python)
      shift
      PASS_ARGS+=(--python "${1:?--python needs an interpreter}")
      ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "[cofiswarm-install] unknown flag: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

log() { echo "[cofiswarm-install] $*"; }
fail() { echo "[cofiswarm-install] ERROR: $*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "'$1' is required but was not found on PATH"
}

need_cmd curl
need_cmd tar
need_cmd uname
need_cmd mktemp
need_cmd python3

OS="$(uname -s)"
ARCH="$(uname -m)"
case "${OS}/${ARCH}" in
  Darwin/arm64) PLAT="darwin-arm64" ;;
  Linux/x86_64) PLAT="linux-x64" ;;
  Linux/aarch64|Linux/arm64) PLAT="linux-arm64" ;;
  *)
    fail "unsupported platform ${OS}/${ARCH}. Need macOS arm64 (Apple Silicon) or Linux x64/arm64."
    ;;
esac
log "platform ${PLAT}"

mkdir -p "${INSTALL_DIR}"
INSTALL_DIR="$(cd "${INSTALL_DIR}" && pwd)"

TMP="$(mktemp -d)"
cleanup() { rm -rf "${TMP}"; }
trap cleanup EXIT

AUTH_HEADER=()
if [ -n "${GITHUB_TOKEN:-}" ]; then
  AUTH_HEADER=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
elif [ -n "${GH_TOKEN:-}" ]; then
  AUTH_HEADER=(-H "Authorization: Bearer ${GH_TOKEN}")
fi

fetch_release_json() {
  local url
  if [ -n "${TAG}" ]; then
    url="${API_BASE}/releases/tags/${TAG}"
  else
    url="${API_BASE}/releases/latest"
  fi
  curl -fsSL "${AUTH_HEADER[@]}" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "${url}"
}

log "querying GitHub Releases for ${REPO}${TAG:+ (tag ${TAG})}…"
RELEASE_JSON="$(fetch_release_json)" || fail "could not fetch release metadata from ${REPO}. Is a release published?"

ASSET_LINE="$(
  printf '%s' "${RELEASE_JSON}" | python3 -c '
import json, sys
plat = sys.argv[1]
data = json.load(sys.stdin)
tag = data.get("tag_name") or ""
assets = data.get("assets") or []
prefix = f"cofiswarm-desktop-{plat}-dist-"
cands = []
for a in assets:
    name = a.get("name") or ""
    if name.startswith(prefix) and name.endswith(".tar.gz") and not name.endswith(".tar.gz.sha256"):
        cands.append((name, a.get("browser_download_url") or ""))
cands.sort(key=lambda x: x[0], reverse=True)
if not cands:
    names = ", ".join(sorted((a.get("name") or "") for a in assets)) or "(no assets)"
    print(f"NONE\t{tag}\t{names}")
    sys.exit(0)
name, url = cands[0]
print(f"OK\t{tag}\t{name}\t{url}")
' "${PLAT}"
)" || fail "failed to parse release JSON"

STATUS="$(printf '%s' "${ASSET_LINE}" | cut -f1)"
REL_TAG="$(printf '%s' "${ASSET_LINE}" | cut -f2)"
if [ "${STATUS}" != "OK" ]; then
  FOUND="$(printf '%s' "${ASSET_LINE}" | cut -f3-)"
  fail "no asset matching cofiswarm-desktop-${PLAT}-dist-*.tar.gz on release '${REL_TAG:-unknown}'. Assets: ${FOUND}"
fi
ASSET_NAME="$(printf '%s' "${ASSET_LINE}" | cut -f3)"
ASSET_URL="$(printf '%s' "${ASSET_LINE}" | cut -f4)"
[ -n "${ASSET_URL}" ] || ASSET_URL="${DOWNLOAD_BASE}/${REL_TAG}/${ASSET_NAME}"

log "release ${REL_TAG} → ${ASSET_NAME}"
ARCHIVE="${TMP}/${ASSET_NAME}"
curl -fL --retry 3 --retry-delay 2 "${AUTH_HEADER[@]}" -o "${ARCHIVE}" "${ASSET_URL}" \
  || fail "download failed: ${ASSET_URL}"

SUM_URL="${ASSET_URL}.sha256"
SUM_FILE="${ARCHIVE}.sha256"
if curl -fsSL "${AUTH_HEADER[@]}" -o "${SUM_FILE}" "${SUM_URL}" 2>/dev/null; then
  log "verifying SHA-256…"
  if command -v shasum >/dev/null 2>&1; then
    ( cd "${TMP}" && shasum -a 256 -c "$(basename "${SUM_FILE}")" ) \
      || fail "SHA-256 mismatch for ${ASSET_NAME}"
  elif command -v sha256sum >/dev/null 2>&1; then
    ( cd "${TMP}" && sha256sum -c "$(basename "${SUM_FILE}")" ) \
      || fail "SHA-256 mismatch for ${ASSET_NAME}"
  else
    log "warning: no shasum/sha256sum; skipping checksum verify"
  fi
else
  log "no ${ASSET_NAME}.sha256 beside the asset; skipping checksum verify"
fi

log "extracting into ${INSTALL_DIR}…"
tar -xzf "${ARCHIVE}" -C "${INSTALL_DIR}"
DIST_DIR="${INSTALL_DIR}/dist"
[ -d "${DIST_DIR}" ] || fail "archive did not contain a dist/ directory"
[ -f "${DIST_DIR}/install.sh" ] || fail "dist/install.sh missing from the archive"
[ -f "${DIST_DIR}/cofiswarm-desktop.mjs" ] || fail "dist/cofiswarm-desktop.mjs missing from the archive"

if [ "${DOWNLOAD_ONLY}" -eq 1 ]; then
  log "download-only: extracted to ${DIST_DIR}"
  trap - EXIT
  cleanup
  exit 0
fi

need_cmd node
log "running dist/install.sh…"
if [ "${#PASS_ARGS[@]}" -gt 0 ]; then
  bash "${DIST_DIR}/install.sh" "${PASS_ARGS[@]}"
else
  bash "${DIST_DIR}/install.sh"
fi

cat <<EOF

[cofiswarm-install] done.
  Launch:  cd ${DIST_DIR} && node cofiswarm-desktop.mjs
  UI:      http://localhost:3000
EOF
