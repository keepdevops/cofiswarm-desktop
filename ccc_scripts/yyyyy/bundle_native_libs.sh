#!/bin/bash
# bundle_native_libs.sh — make the installed native binaries relocatable.
#
# Usage: bundle_native_libs.sh <bin-dir> <binary>...
#
# macOS: the coordinator links libpq (→ openssl, krb5, openldap) from the
# macos_deps.sh prefix, which the target Mac does not have. This copies every non-system dylib (transitively) into
# <bin-dir>/lib/, rewrites each reference to @rpath/<name>, gives binaries an
# @executable_path/lib rpath and the libs an @loader_path one, and ad-hoc signs
# the libs. The caller signs the binaries afterwards (install_name_tool
# invalidates their signature). Fails if any absolute non-system path remains.
#
# Linux: binaries reference libraries by soname, resolved by ld.so — there is no
# absolute path to rewrite. This only fails if a dependency does not resolve.
set -euo pipefail

log() { echo "[bundle-libs] $*"; }
err() { echo "[bundle-libs] ERROR: $*" >&2; }

[ $# -ge 2 ] || { err "usage: $0 <bin-dir> <binary>..."; exit 2; }
BIN_DIR="$1"; shift

if [ "$(uname -s)" != "Darwin" ]; then
  for b in "$@"; do
    missing="$(ldd "$BIN_DIR/$b" 2>&1 | grep 'not found' || true)"
    if [ -n "$missing" ]; then
      err "$b has unresolved libraries:"; echo "$missing" >&2; exit 1
    fi
  done
  log "Linux: all dependencies resolve by soname — nothing to bundle."
  exit 0
fi

for tool in otool install_name_tool codesign; do
  command -v "$tool" >/dev/null 2>&1 || { err "$tool not found — install the Xcode command line tools"; exit 1; }
done

LIB_DIR="$BIN_DIR/lib"
rm -rf "$LIB_DIR"
mkdir -p "$LIB_DIR"

# System libraries stay as they are — they exist on every macOS install.
is_system() { case "$1" in /usr/lib/*|/System/*) return 0 ;; *) return 1 ;; esac; }

# Dependency install names of a Mach-O file (first line of otool -L is the file
# itself; for a dylib the second is its own id, which we skip by name).
deps_of() {
  local self_id
  self_id="$(otool -D "$1" | sed -n 2p)"
  otool -L "$1" | tail -n +2 | awk '{print $1}' | while read -r d; do
    [ "$d" = "$self_id" ] || echo "$d"
  done
}

# LC_RPATH entries of a Mach-O file.
rpaths_of() {
  otool -l "$1" | awk '/cmd LC_RPATH/{f=1} f&&/ path /{print $2; f=0}'
}

# Resolve an install name (absolute, @rpath/, @loader_path/) to a real file.
resolve() {
  local ref="$1" from="$2" rp cand
  case "$ref" in
    @rpath/*)
      for rp in $(rpaths_of "$from"); do
        rp="${rp/@loader_path/$(dirname "$from")}"
        rp="${rp/@executable_path/$(dirname "$from")}"
        cand="$rp/${ref#@rpath/}"
        [ -f "$cand" ] && { echo "$cand"; return 0; }
      done ;;
    @loader_path/*|@executable_path/*)
      cand="$(dirname "$from")/${ref#@*_path/}"
      [ -f "$cand" ] && { echo "$cand"; return 0; } ;;
    *) [ -f "$ref" ] && { echo "$ref"; return 0; } ;;
  esac
  return 1
}

# Redistributing a library means shipping its notices: lib/licenses/<package>/.
copy_licenses() {
  local root pkg found="" f
  root="$(cd "$(dirname "$1")/.." && pwd -P)"
  if [ -d "$root/conda-meta" ]; then copy_conda_licenses "$root" "$1"; return; fi
  case "$root" in
    */Cellar/*) pkg="$(basename "$(dirname "$root")")" ;;
    *) pkg="$(basename "$root")" ;;
  esac
  [ -d "$LIB_DIR/licenses/$pkg" ] && return 0
  mkdir -p "$LIB_DIR/licenses/$pkg"
  for f in "$root"/LICENSE* "$root"/LICENCE* "$root"/COPYING* "$root"/COPYRIGHT* "$root"/NOTICE*; do
    [ -f "$f" ] || continue
    cp -L "$f" "$LIB_DIR/licenses/$pkg/"
    found=1
  done
  [ -n "$found" ] || { err "no license file for bundled $pkg under $root"; exit 1; }
}

# A conda prefix holds no per-package license files; each package's notices are
# in its extracted cache directory, named by conda-meta.
copy_conda_licenses() {
  python3 -I - "$1" "$2" "$LIB_DIR/licenses" <<'PY' || { err "no license files for $2"; exit 1; }
import glob, json, os, shutil, sys
prefix, lib, out = sys.argv[1], os.path.realpath(sys.argv[2]), sys.argv[3]
for meta in glob.glob(os.path.join(prefix, "conda-meta", "*.json")):
    with open(meta) as fh:
        pkg = json.load(fh)
    if not any(os.path.realpath(os.path.join(prefix, f)) == lib for f in pkg["files"]):
        continue
    src = os.path.join(pkg["extracted_package_dir"], "info", "licenses")
    if not os.path.isdir(src) or not os.listdir(src):
        sys.exit(f"{pkg['name']}: nothing under {src}")
    shutil.copytree(src, os.path.join(out, pkg["name"]), dirs_exist_ok=True)
    sys.exit(0)
sys.exit(f"no conda package owns {lib}")
PY
}

# Libraries linked statically leave no dylib to follow; macos_deps.sh keeps
# their notices beside the prefix it builds.
# shellcheck source=macos_target.sh
. "$(cd "$(dirname "$0")" && pwd)/macos_target.sh"
STATIC_LICENSES="$(bash "$(dirname "$0")/macos_deps.sh")/static-licenses"
{ mkdir -p "$LIB_DIR/licenses" && cp -R "$STATIC_LICENSES/." "$LIB_DIR/licenses/"; } \
  || { err "cannot copy static-library licenses from $STATIC_LICENSES"; exit 1; }

# Breadth-first walk. QUEUE holds files still to scan (originals for libs, so
# @rpath refs resolve against the Homebrew tree they came from).
QUEUE=()
for b in "$@"; do
  [ -f "$BIN_DIR/$b" ] || { err "missing binary: $BIN_DIR/$b"; exit 1; }
  QUEUE+=("$BIN_DIR/$b")
done
BUNDLED=" "
i=0
while [ $i -lt ${#QUEUE[@]} ]; do
  f="${QUEUE[$i]}"; i=$((i + 1))
  for d in $(deps_of "$f"); do
    is_system "$d" && continue
    name="$(basename "$d")"
    case "$BUNDLED" in *" $name "*) continue ;; esac
    real="$(resolve "$d" "$f")" || { err "cannot resolve $d (needed by $f)"; exit 1; }
    cp -L "$real" "$LIB_DIR/$name"
    chmod u+w "$LIB_DIR/$name"
    BUNDLED="$BUNDLED$name "
    QUEUE+=("$real")
    log "bundled $name  <- $real"
    copy_licenses "$real"
  done
done

# Rewrite every non-system reference in a file to @rpath/<basename>, and replace
# its rpaths with the single relative one given.
relink() {
  local f="$1" rpath="$2" d rp
  # Drop the old signature first: rewriting would invalidate it anyway, and
  # install_name_tool warns on every edit of a signed file.
  codesign --remove-signature "$f"
  for d in $(deps_of "$f"); do
    is_system "$d" && continue
    install_name_tool -change "$d" "@rpath/$(basename "$d")" "$f"
  done
  for rp in $(rpaths_of "$f"); do
    install_name_tool -delete_rpath "$rp" "$f"
  done
  install_name_tool -add_rpath "$rpath" "$f"
}

for lib in "$LIB_DIR"/*.dylib; do
  [ -f "$lib" ] || continue
  relink "$lib" "@loader_path"
  install_name_tool -id "@rpath/$(basename "$lib")" "$lib"
  codesign --force --sign - "$lib"
done
for b in "$@"; do
  relink "$BIN_DIR/$b" "@executable_path/lib"
done

# Fail loudly if anything absolute and non-system survived the rewrite.
bad=0
CHECK=()
for b in "$@"; do CHECK+=("$BIN_DIR/$b"); done
for lib in "$LIB_DIR"/*.dylib; do [ -f "$lib" ] && CHECK+=("$lib"); done
for f in "${CHECK[@]}"; do
  for d in $(deps_of "$f") $(rpaths_of "$f"); do
    case "$d" in @*) continue ;; esac
    is_system "$d" && continue
    err "$f still references $d"; bad=1
  done
done
[ $bad -eq 0 ] || exit 1
[ "$BUNDLED" = " " ] && rmdir "$LIB_DIR"
log "done — no absolute library paths remain."
