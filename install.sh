#!/usr/bin/env bash
# Cofiswarm Desktop - one-command installer for keepdevops/cofiswarm-desktop.
#
#   curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash
#   curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --yes
#
# Installs Node 22+ if needed, optional Python/Docker, llama-server, one small
# default GGUF, the latest release dist for this platform, a launcher, then a
# health check. Idempotent. macOS arm64 needs a matching release asset.
set -euo pipefail

INSTALLER_VERSION="2.1.4"
REPO="keepdevops/cofiswarm-desktop"
API_BASE="https://api.github.com/repos/${REPO}"
GGML_REPO="ggml-org/llama.cpp"
DEFAULT_MODEL_REPO="bartowski/Llama-3.2-1B-Instruct-GGUF"
DEFAULT_MODEL_FILE="Llama-3.2-1B-Instruct-Q4_K_M.gguf"
DEFAULT_MODEL_SUBDIR="small"

PREFIX="${COFISWARM_HOME:-${HOME}/.local/share/cofiswarm-desktop}"
BIN_DIR="${COFISWARM_BIN:-${HOME}/.local/bin}"
TAG=""
ASSUME_YES=0
WITH_PYTHON=1
WITH_DOCKER=1
WITH_MODELS=1
DO_UNINSTALL=0
SHOW_VERSION=0
PASS_DIST=()

usage() {
  cat <<EOF
Cofiswarm Desktop installer v${INSTALLER_VERSION}

Usage:
  install.sh [options]

Options:
  --yes, -y          Do not prompt before using sudo for missing packages
  --dir DIR          Install root (default: ~/.local/share/cofiswarm-desktop)
  --tag TAG          Release tag (default: latest)
  --no-python        Skip Python sidecar venv (C++-only)
  --no-docker        Skip RAG pgvector image build
  --no-models        Do not download the default GGUF
  --uninstall        Remove this install, launcher, and installer-owned config
  --version          Print installer and installed versions
  -h, --help         Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y) ASSUME_YES=1 ;;
    --dir) shift; PREFIX="${1:?--dir needs a directory}" ;;
    --tag) shift; TAG="${1:?--tag needs a tag}" ;;
    --no-python) WITH_PYTHON=0; PASS_DIST+=(--no-python) ;;
    --no-docker) WITH_DOCKER=0; PASS_DIST+=(--no-docker) ;;
    --no-models) WITH_MODELS=0 ;;
    --uninstall) DO_UNINSTALL=1 ;;
    --version) SHOW_VERSION=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[cofiswarm-install] unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

log() { echo "[cofiswarm-install] $*" >&2; }
warn() { echo "[cofiswarm-install] WARN: $*" >&2; }
fail() { echo "[cofiswarm-install] ERROR: $*" >&2; exit 1; }
need_cmd() { command -v "$1" >/dev/null 2>&1 || fail "'$1' is required on PATH"; }

have_sudo() { command -v sudo >/dev/null 2>&1; }

confirm_sudo() {
  local reason="$1"
  if [ "${ASSUME_YES}" -eq 1 ]; then return 0; fi
  if [ ! -t 0 ]; then
    fail "missing prerequisites (${reason}). Re-run with --yes to allow sudo, or install them yourself."
  fi
  printf '[cofiswarm-install] %s\nInstall with sudo now? [y/N] ' "${reason}"
  read -r ans
  case "${ans}" in y|Y|yes|YES) return 0 ;; *) fail "aborted (sudo not approved)" ;; esac
}

run_sudo() {
  if [ "$(id -u)" -eq 0 ]; then
    # Drop sudo-only flags (e.g. -E) when already root.
    local -a args=()
    while [ $# -gt 0 ]; do
      case "$1" in
        -E) shift ;;
        *) args+=("$1"); shift ;;
      esac
    done
    "${args[@]}"
    return
  fi
  have_sudo || fail "sudo is required to install: $*"
  sudo "$@"
}

OS="$(uname -s)"
ARCH="$(uname -m)"
case "${OS}/${ARCH}" in
  Darwin/arm64) PLAT="darwin-arm64"; GGML_ASSET_SUFFIX="macos-arm64" ;;
  Linux/x86_64) PLAT="linux-x64"; GGML_ASSET_SUFFIX="ubuntu-x64" ;;
  Linux/aarch64|Linux/arm64) PLAT="linux-arm64"; GGML_ASSET_SUFFIX="ubuntu-arm64" ;;
  Darwin/x86_64)
    fail "Intel macOS is not supported. Use Apple Silicon (arm64) or Linux x64/arm64."
    ;;
  *)
    fail "unsupported platform ${OS}/${ARCH}. Supported: macOS arm64, Linux x64, Linux arm64."
    ;;
esac

AUTH_HEADER=()
if [ -n "${GITHUB_TOKEN:-}" ]; then AUTH_HEADER=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
elif [ -n "${GH_TOKEN:-}" ]; then AUTH_HEADER=(-H "Authorization: Bearer ${GH_TOKEN}"); fi

installed_version() {
  if [ -f "${PREFIX}/VERSION" ]; then cat "${PREFIX}/VERSION"; else echo "none"; fi
}

if [ "${SHOW_VERSION}" -eq 1 ]; then
  echo "installer: ${INSTALLER_VERSION}"
  echo "installed: $(installed_version)"
  echo "prefix:    ${PREFIX}"
  echo "platform:  ${PLAT}"
  exit 0
fi

if [ "${DO_UNINSTALL}" -eq 1 ]; then
  log "uninstalling from ${PREFIX}"
  rm -f "${BIN_DIR}/cofiswarm-desktop"
  rm -rf "${PREFIX}"
  # Installer-owned run roster only (marker file). Leave other ~/.matrix data alone.
  if [ -f "${HOME}/.matrix/run/.cofiswarm-desktop-installer" ]; then
    rm -f "${HOME}/.matrix/run/swarm-config.json" \
          "${HOME}/.matrix/run/.cofiswarm-desktop-installer"
  fi
  log "uninstall complete"
  exit 0
fi

need_cmd curl
need_cmd tar
need_cmd mktemp
need_cmd python3
need_cmd uname

node_major() {
  command -v node >/dev/null 2>&1 || { echo 0; return; }
  node -p 'parseInt(process.versions.node.split(".")[0],10)' 2>/dev/null || echo 0
}

ensure_node() {
  local maj
  maj="$(node_major)"
  if [ "${maj}" -ge 22 ]; then
    log "node $(node -v) ✓"
    return 0
  fi
  case "${OS}" in
    Darwin)
      command -v brew >/dev/null 2>&1 || fail "Homebrew is required to install Node on macOS (https://brew.sh)."
      confirm_sudo "Node.js ≥ 22 is missing (found ${maj}). Will run: brew install node@22"
      brew install node@22
      brew link --overwrite --force node@22 >/dev/null 2>&1 || true
      ;;
    Linux)
      confirm_sudo "Node.js ≥ 22 is missing (found ${maj}). Will install Node 22 via NodeSource."
      need_cmd apt-get
      curl -fsSL https://deb.nodesource.com/setup_22.x | run_sudo -E bash -
      run_sudo apt-get install -y nodejs
      ;;
  esac
  maj="$(node_major)"
  [ "${maj}" -ge 22 ] || fail "Node ≥ 22 still missing after install (found $(node -v 2>/dev/null || echo none))"
  log "node $(node -v) ✓"
}

ensure_linux_runtime_libs() {
  [ "${OS}" = Linux ] || return 0
  command -v apt-get >/dev/null 2>&1 || { warn "not apt-based; install libpq and prometheus-cpp runtime libs yourself if the coordinator fails to load"; return 0; }
  local need=()
  dpkg -s libpq5 >/dev/null 2>&1 || need+=(libpq5)
  dpkg -s libprometheus-cpp-core1.0 >/dev/null 2>&1 || need+=(libprometheus-cpp-core1.0)
  dpkg -s libgomp1 >/dev/null 2>&1 || need+=(libgomp1)
  if [ "${#need[@]}" -eq 0 ]; then
    log "linux runtime libs ✓"
    return 0
  fi
  confirm_sudo "Missing packages: ${need[*]}"
  run_sudo apt-get update -qq
  run_sudo apt-get install -y "${need[@]}"
}

ensure_python_optional() {
  [ "${WITH_PYTHON}" -eq 1 ] || { log "skipping Python (--no-python)"; return 0; }
  local ver minor need_pkg=0
  ver="$(python3 -c 'import sys; print("%d.%d"%sys.version_info[:2])' 2>/dev/null || echo 0.0)"
  minor="${ver#*.}"
  if ! { [ "${ver%%.*}" -gt 3 ] || { [ "${ver%%.*}" = 3 ] && [ "${minor}" -ge 11 ]; }; }; then
    need_pkg=1
  fi
  # Debian/Ubuntu ship a python3 without ensurepip unless python3-venv is installed.
  if [ "${OS}" = Linux ] && command -v apt-get >/dev/null 2>&1; then
    if ! python3 -c 'import ensurepip' >/dev/null 2>&1; then
      need_pkg=1
    fi
  fi
  if [ "${need_pkg}" -eq 0 ]; then
    log "python ${ver} ✓"
    return 0
  fi
  case "${OS}" in
    Darwin)
      command -v brew >/dev/null 2>&1 || fail "Homebrew required to install Python 3.12"
      confirm_sudo "Python ≥ 3.11 / venv support missing (found ${ver}). Will run: brew install python@3.12"
      brew install python@3.12
      ;;
    Linux)
      confirm_sudo "Python ≥ 3.11 or python3-venv missing (found ${ver}). Will install python3 and python3-venv."
      run_sudo apt-get update -qq
      run_sudo apt-get install -y python3 python3-venv
      ;;
  esac
}

ensure_docker_optional() {
  [ "${WITH_DOCKER}" -eq 1 ] || { log "skipping Docker (--no-docker)"; return 0; }
  if command -v docker >/dev/null 2>&1; then
    log "docker $(docker --version 2>/dev/null | head -1) ✓"
    return 0
  fi
  warn "Docker not found. RAG image build will be skipped until Docker is installed."
  PASS_DIST+=(--no-docker)
  WITH_DOCKER=0
}

fetch_json() {
  curl -fsSL "${AUTH_HEADER[@]}" -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" "$1"
}

latest_ggml_tag() {
  fetch_json "https://api.github.com/repos/${GGML_REPO}/releases?per_page=15" | python3 -c '
import json,sys
want=sys.argv[1]
for rel in json.load(sys.stdin):
    for a in rel.get("assets") or []:
        name=a.get("name") or ""
        if name==f"llama-{rel.get("tag_name")}-bin-{want}.tar.gz":
            print(rel["tag_name"]); sys.exit(0)
sys.exit(1)
' "${GGML_ASSET_SUFFIX}"
}

ensure_llama_server() {
  mkdir -p "${PREFIX}/llama"
  local dest="${PREFIX}/llama/llama-server"
  if [ -x "${dest}" ]; then
    log "llama-server already at ${dest} ✓"
    return 0
  fi
  if command -v llama-server >/dev/null 2>&1; then
    log "using llama-server from PATH: $(command -v llama-server)"
    ln -sfn "$(command -v llama-server)" "${dest}"
    return 0
  fi
  case "${OS}" in
    Darwin)
      if command -v brew >/dev/null 2>&1 && brew list llama.cpp >/dev/null 2>&1; then
        ln -sfn "$(brew --prefix llama.cpp)/bin/llama-server" "${dest}" 2>/dev/null \
          || cp "$(brew --prefix llama.cpp)/bin/llama-server" "${dest}"
        chmod +x "${dest}"
        log "llama-server from Homebrew ✓"
        return 0
      fi
      if command -v brew >/dev/null 2>&1; then
        confirm_sudo "llama-server missing. Will run: brew install llama.cpp"
        brew install llama.cpp
        ln -sfn "$(brew --prefix llama.cpp)/bin/llama-server" "${dest}" 2>/dev/null \
          || cp "$(brew --prefix llama.cpp)/bin/llama-server" "${dest}"
        chmod +x "${dest}"
        log "llama-server from Homebrew ✓"
        return 0
      fi
      ;;
  esac
  local tag asset url tmp
  tag="$(latest_ggml_tag)" || fail "could not find a ggml-org/llama.cpp release with llama-*-bin-${GGML_ASSET_SUFFIX}.tar.gz"
  asset="llama-${tag}-bin-${GGML_ASSET_SUFFIX}.tar.gz"
  url="https://github.com/${GGML_REPO}/releases/download/${tag}/${asset}"
  log "downloading ${asset}…"
  tmp="$(mktemp -d)"
  curl -fL --retry 3 -o "${tmp}/${asset}" "${url}"
  tar -xzf "${tmp}/${asset}" -C "${tmp}"
  local found
  found="$(find "${tmp}" -type f -name llama-server | head -1)"
  [ -n "${found}" ] || fail "llama-server not inside ${asset}"
  mkdir -p "${PREFIX}/llama"
  # Keep shared libs next to the real binary. Do not symlink llama-server out of
  # that directory: the ggml builds resolve .so files via $ORIGIN.
  rm -rf "${PREFIX}/llama/pkg"
  mkdir -p "${PREFIX}/llama/pkg"
  cp -a "$(dirname "${found}")/." "${PREFIX}/llama/pkg/"
  chmod +x "${PREFIX}/llama/pkg/llama-server"
  cat > "${dest}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
HERE="${PREFIX}/llama/pkg"
export LD_LIBRARY_PATH="\${HERE}\${LD_LIBRARY_PATH:+:\${LD_LIBRARY_PATH}}"
export DYLD_LIBRARY_PATH="\${HERE}\${DYLD_LIBRARY_PATH:+:\${DYLD_LIBRARY_PATH}}"
exec "\${HERE}/llama-server" "\$@"
EOF
  chmod +x "${dest}"
  rm -rf "${tmp}"
  log "llama-server ${tag} ✓"
}

ensure_model() {
  [ "${WITH_MODELS}" -eq 1 ] || { log "skipping default GGUF (--no-models)"; return 0; }
  local dir="${PREFIX}/models/${DEFAULT_MODEL_SUBDIR}"
  local path="${dir}/${DEFAULT_MODEL_FILE}"
  mkdir -p "${dir}"
  if [ -f "${path}" ] && [ -s "${path}" ]; then
    log "model already present: ${path} ✓"
    echo "${path}"
    return 0
  fi
  local url="https://huggingface.co/${DEFAULT_MODEL_REPO}/resolve/main/${DEFAULT_MODEL_FILE}"
  log "downloading default GGUF ${DEFAULT_MODEL_FILE} (one small starter model)…"
  curl -fL --retry 3 -o "${path}.partial" "${url}"
  mv "${path}.partial" "${path}"
  log "model saved: ${path}"
  echo "${path}"
}

write_starter_config() {
  local model_path="$1"
  local src="${PREFIX}/dist/config/default.json"
  local out="${PREFIX}/config/starter.json"
  mkdir -p "${PREFIX}/config"
  [ -f "${src}" ] || fail "missing ${src}"
  python3 - "${src}" "${out}" "${model_path}" <<'PY'
import json, sys
src, out, model = sys.argv[1:4]
doc = json.load(open(src))
agents = doc.get("agents") or []
for a in agents:
    if isinstance(a, dict) and "model" in a:
        a["model"] = model
        a["engine"] = "llama"
doc["agents"] = agents
json.dump(doc, open(out, "w"), indent=2)
PY
  mkdir -p "${HOME}/.matrix/run"
  cp -f "${out}" "${HOME}/.matrix/run/swarm-config.json"
  printf 'installer %s\n' "${INSTALLER_VERSION}" > "${HOME}/.matrix/run/.cofiswarm-desktop-installer"
  log "starter roster -> all agents use ${model_path}"
}

write_env_and_launcher() {
  mkdir -p "${PREFIX}" "${BIN_DIR}"
  cat > "${PREFIX}/env.sh" <<EOF
# Generated by cofiswarm-desktop install.sh - do not edit by hand unless you mean to.
export MATRIX_MODEL_DIR="${PREFIX}/models"
export MATRIX_LLAMA_SERVER="${PREFIX}/llama/pkg/llama-server"
export MATRIX_BIND_HOST="\${MATRIX_BIND_HOST:-127.0.0.1}"
# ggml shared objects live beside the real llama-server binary (linker ORIGIN)
export LD_LIBRARY_PATH="${PREFIX}/llama/pkg\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
export DYLD_LIBRARY_PATH="${PREFIX}/llama/pkg\${DYLD_LIBRARY_PATH:+:\$DYLD_LIBRARY_PATH}"
EOF
  cat > "${BIN_DIR}/cofiswarm-desktop" <<EOF
#!/usr/bin/env bash
set -euo pipefail
PREFIX="${PREFIX}"
# shellcheck disable=SC1091
. "\${PREFIX}/env.sh"
cd "\${PREFIX}"
exec node "\${PREFIX}/dist/cofiswarm-desktop.mjs" "\$@"
EOF
  chmod +x "${BIN_DIR}/cofiswarm-desktop"
  case ":${PATH}:" in
    *":${BIN_DIR}:"*) ;;
    *)
      warn "add ${BIN_DIR} to PATH to run 'cofiswarm-desktop' from any directory"
      ;;
  esac
  log "launcher: ${BIN_DIR}/cofiswarm-desktop"
}

resolve_release_asset() {
  # Prefer stable names via /releases/latest/download (no API, avoids rate limits).
  # Stamped names and explicit --tag still use the Releases API when needed.
  local stable="cofiswarm-desktop-${PLAT}-dist.tar.gz"
  local base="https://github.com/${REPO}/releases"
  local asset_url="" rel_tag="" name="" code

  if [ -z "${TAG}" ]; then
    code="$(curl -sI -L -o /dev/null -w '%{http_code}' "${base}/latest/download/${stable}" || true)"
    if [ "${code}" = "200" ]; then
      # Resolve the tag latest currently points at (HTML redirect), best-effort.
      rel_tag="$(curl -fsSLI "${base}/latest" | tr -d '\r' | awk -F'/tag/' 'tolower($0) ~ /^location:/ {print $2; exit}')"
      rel_tag="${rel_tag%%\?*}"
      rel_tag="${rel_tag%/}"
      [ -n "${rel_tag}" ] || rel_tag="latest"
      name="${stable}"
      asset_url="${base}/latest/download/${stable}"
      printf 'OK\t%s\t%s\t%s\n' "${rel_tag}" "${name}" "${asset_url}"
      return 0
    fi
  fi

  local url json asset_line
  if [ -n "${TAG}" ]; then url="${API_BASE}/releases/tags/${TAG}"
  else url="${API_BASE}/releases/latest"; fi
  log "querying ${REPO} releases API…"
  json="$(fetch_json "${url}")" || fail "could not fetch release metadata. Is a release published?"
  asset_line="$(
    printf '%s' "${json}" | python3 -c '
import json,sys
plat=sys.argv[1]
data=json.load(sys.stdin)
tag=data.get("tag_name") or ""
stable=f"cofiswarm-desktop-{plat}-dist.tar.gz"
prefix=f"cofiswarm-desktop-{plat}-dist-"
cands=[]
stable_hit=None
for a in data.get("assets") or []:
    name=a.get("name") or ""
    url=a.get("browser_download_url") or ""
    if name==stable:
        stable_hit=(name, url)
    if name.startswith(prefix) and name.endswith(".tar.gz") and not name.endswith(".sha256"):
        cands.append((name, url))
if stable_hit:
    print(f"OK\t{tag}\t{stable_hit[0]}\t{stable_hit[1]}")
    raise SystemExit(0)
cands.sort(reverse=True)
if not cands:
    names=", ".join(sorted((a.get("name") or "") for a in (data.get("assets") or []))) or "(no assets)"
    print(f"NONE\t{tag}\t{names}")
    raise SystemExit(0)
print(f"OK\t{tag}\t{cands[0][0]}\t{cands[0][1]}")
' "${PLAT}"
  )"
  printf '%s\n' "${asset_line}"
}

download_release() {
  local asset_line status rel_tag name asset_url archive sum_url
  asset_line="$(resolve_release_asset)"
  status="$(printf '%s' "${asset_line}" | cut -f1)"
  rel_tag="$(printf '%s' "${asset_line}" | cut -f2)"
  if [ "${status}" != "OK" ]; then
    if [ "${PLAT}" = "darwin-arm64" ]; then
      fail "no macOS arm64 release asset yet on ${REPO}. Linux x64 is published; build/publish cofiswarm-desktop-darwin-arm64-dist-*.tar.gz on an Apple Silicon host, then re-run."
    fi
    if [ "${PLAT}" = "linux-arm64" ]; then
      fail "no Linux arm64 release asset on ${REPO} yet (this release may be x64-only). Assets: $(printf '%s' "${asset_line}" | cut -f3-)"
    fi
    fail "no asset matching cofiswarm-desktop-${PLAT}-dist*.tar.gz. Assets: $(printf '%s' "${asset_line}" | cut -f3-)"
  fi
  name="$(printf '%s' "${asset_line}" | cut -f3)"
  asset_url="$(printf '%s' "${asset_line}" | cut -f4)"
  log "release ${rel_tag} -> ${name}"
  if [ -f "${PREFIX}/VERSION" ] && [ "$(cat "${PREFIX}/VERSION")" = "${rel_tag}" ] \
     && [ -x "${PREFIX}/dist/bin/coordinator" ] && [ -x "${PREFIX}/dist/bin/proxy" ]; then
    log "already installed ${rel_tag} at ${PREFIX} (idempotent skip of download)"
    printf '%s\n' "${rel_tag}"
    return 0
  fi
  mkdir -p "${PREFIX}"
  archive="${PREFIX}/${name}"
  curl -fL --retry 3 -o "${archive}" "${asset_url}"
  sum_url="${asset_url}.sha256"
  if curl -fsSL -o "${archive}.sha256" "${sum_url}" 2>/dev/null; then
    log "verifying SHA-256..."
    if command -v shasum >/dev/null 2>&1; then
      ( cd "${PREFIX}" && shasum -a 256 -c "$(basename "${archive}.sha256")" ) >&2
    else
      ( cd "${PREFIX}" && sha256sum -c "$(basename "${archive}.sha256")" ) >&2
    fi
  else
    warn "no sidecar .sha256 for ${name}; continuing without checksum verify"
  fi
  rm -rf "${PREFIX}/dist"
  tar -xzf "${archive}" -C "${PREFIX}"
  [ -d "${PREFIX}/dist" ] || fail "archive did not contain dist/"
  printf '%s\n' "${rel_tag}" > "${PREFIX}/VERSION"
  printf '%s\n' "${rel_tag}"
}

health_check() {
  # shellcheck disable=SC1091
  . "${PREFIX}/env.sh"
  [ -x "${PREFIX}/dist/bin/coordinator" ] || fail "health: coordinator missing"
  [ -x "${PREFIX}/dist/bin/proxy" ] || fail "health: proxy missing"
  [ -x "${MATRIX_LLAMA_SERVER}" ] || fail "health: llama-server missing at ${MATRIX_LLAMA_SERVER}"
  "${MATRIX_LLAMA_SERVER}" --version >/dev/null 2>&1 \
    || "${MATRIX_LLAMA_SERVER}" -h >/dev/null 2>&1 \
    || fail "health: llama-server did not run"
  node --check "${PREFIX}/dist/cofiswarm-desktop.mjs" >/dev/null 2>&1 \
    || fail "health: node could not parse cofiswarm-desktop.mjs"
  # Brief stack smoke: start launcher, hit coordinator health, then stop.
  local logf pid
  logf="$(mktemp)"
  (
    cd "${PREFIX}"
    # shellcheck disable=SC1091
    . "${PREFIX}/env.sh"
    node "${PREFIX}/dist/cofiswarm-desktop.mjs" >"${logf}" 2>&1
  ) &
  pid=$!
  local ok=0
  local n=0
  while [ "${n}" -lt 40 ]; do
    n=$((n + 1))
    if curl -fsS --max-time 1 "http://127.0.0.1:8000/api/health" >/dev/null 2>&1 \
       || curl -fsS --max-time 1 "http://127.0.0.1:3002/api/health" >/dev/null 2>&1; then
      ok=1
      break
    fi
    if ! kill -0 "${pid}" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done
  if kill -0 "${pid}" 2>/dev/null; then
    kill -TERM "${pid}" 2>/dev/null || true
    wait "${pid}" 2>/dev/null || true
  fi
  # Also stop children the launcher may have detached.
  if [ -x "${BIN_DIR}/cofiswarm-desktop" ] && [ -f "${PREFIX}/dist/cofiswarm-desktop-uninstall.mjs" ]; then
    node "${PREFIX}/dist/cofiswarm-desktop-uninstall.mjs" >/dev/null 2>&1 || true
  fi
  if [ "${ok}" -ne 1 ]; then
    warn "health: stack did not answer /api/health in time (see ${logf}). Binaries and llama-server still look OK."
    return 0
  fi
  rm -f "${logf}"
  log "health check ✓ (coordinator/proxy answered)"
}

# ── main ─────────────────────────────────────────────────────────────────────
log "platform ${PLAT}"
log "install root ${PREFIX}"
mkdir -p "${PREFIX}"

ensure_node
ensure_linux_runtime_libs
ensure_python_optional
ensure_docker_optional
ensure_llama_server

REL_TAG="$(download_release)"
log "using release ${REL_TAG}"

MODEL_PATH=""
if [ "${WITH_MODELS}" -eq 1 ]; then
  MODEL_PATH="$(ensure_model)"
else
  # Still rewrite to the conventional path so a later model drop-in works.
  MODEL_PATH="${PREFIX}/models/${DEFAULT_MODEL_SUBDIR}/${DEFAULT_MODEL_FILE}"
  mkdir -p "$(dirname "${MODEL_PATH}")"
fi
write_starter_config "${MODEL_PATH}"

log "running dist/install.sh…"
if [ "${#PASS_DIST[@]}" -gt 0 ]; then
  bash "${PREFIX}/dist/install.sh" "${PASS_DIST[@]}"
else
  bash "${PREFIX}/dist/install.sh"
fi

write_env_and_launcher
health_check

cat <<EOF

[cofiswarm-install] done (${REL_TAG}).

  Start:   ${BIN_DIR}/cofiswarm-desktop
       or: cd ${PREFIX} && . ./env.sh && node dist/cofiswarm-desktop.mjs
  UI:      http://localhost:3000
  Models:  ${PREFIX}/models
  Uninstall: curl -fsSL https://keepdevops.github.io/cofiswarm-desktop/install.sh | bash -s -- --uninstall

EOF
