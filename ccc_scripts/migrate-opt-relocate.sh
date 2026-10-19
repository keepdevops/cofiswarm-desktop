#!/usr/bin/env bash
# migrate-opt-relocate.sh — library-path checks and repair for a moved
# llama.cpp build. Sourced by migrate-opt-prefix.sh; not meant to run alone.
#
# A SHARED llama.cpp build links libllama/libggml through the absolute
# build-tree path CMake baked in (ELF RPATH/RUNPATH, Mach-O LC_RPATH). Move the
# tree and that path dangles. A static build (-DBUILD_SHARED_LIBS=OFF, what the
# installers now produce) has nothing to repair. For an older shared build the
# stale path is rewritten to the binary's own directory — $ORIGIN on Linux,
# @loader_path on macOS — so the tree can move again later without a symlink.
#
# Expects: log, warn, as_needed from the caller.

# stale_rpaths <file> <old-root> — the file's library search paths under old-root.
stale_rpaths() {
  local f="$1" old="$2"
  case "$(uname -s)" in
    Darwin)
      otool -l "$f" 2>/dev/null \
        | awk '/cmd LC_RPATH/{r=1} r&&/ path /{print $2; r=0}' \
        | grep -F -- "$old" || true ;;
    *)
      if command -v readelf >/dev/null 2>&1; then
        readelf -d "$f" 2>/dev/null \
          | sed -n 's/.*(R[UN]*PATH).*\[\(.*\)\]/\1/p' | tr ':' '\n' \
          | grep -F -- "$old" || true
      elif command -v patchelf >/dev/null 2>&1; then
        patchelf --print-rpath "$f" 2>/dev/null | tr ':' '\n' | grep -F -- "$old" || true
      else
        warn "neither readelf nor patchelf is installed — cannot read $f's library path"
      fi ;;
  esac
}

# llama_bin_files <bin-dir> — llama-server plus the shared libraries beside it.
llama_bin_files() {
  local d="$1" f
  for f in "$d"/llama-server "$d"/*.so "$d"/*.so.* "$d"/*.dylib; do
    [ -f "$f" ] && [ ! -L "$f" ] && printf '%s\n' "$f"
  done
}

# needs_relocation <bin-dir> <old-root> — 0 when any file still points at old-root.
needs_relocation() {
  local f
  while IFS= read -r f; do
    [ -n "$(stale_rpaths "$f" "$2")" ] && return 0
  done < <(llama_bin_files "$1")
  return 1
}

# relocate_bin <bin-dir> <old-root> — rewrite stale paths to the binary's own
# directory. Returns non-zero when the tool for this OS is missing or fails.
relocate_bin() {
  local d="$1" old="$2" f p
  case "$(uname -s)" in
    Darwin)
      command -v install_name_tool >/dev/null 2>&1 \
        || { warn "install_name_tool missing (xcode-select --install)"; return 1; }
      while IFS= read -r f; do
        while IFS= read -r p; do
          [ -n "$p" ] || continue
          if otool -l "$f" | grep -q ' path @loader_path '; then
            as_needed "$d" install_name_tool -delete_rpath "$p" "$f" 2>/dev/null || return 1
          else
            as_needed "$d" install_name_tool -rpath "$p" @loader_path "$f" 2>/dev/null || return 1
          fi
        done < <(stale_rpaths "$f" "$old")
        # Editing load commands invalidates the signature; arm64 macOS kills an
        # unsigned binary on launch ("Code Signature Invalid").
        as_needed "$d" codesign --force --sign - "$f" >/dev/null 2>&1 \
          || { warn "codesign failed on $f"; return 1; }
      done < <(llama_bin_files "$d") ;;
    *)
      command -v patchelf >/dev/null 2>&1 \
        || { warn "patchelf missing (sudo apt install patchelf)"; return 1; }
      while IFS= read -r f; do
        [ -n "$(stale_rpaths "$f" "$old")" ] || continue
        # Single quotes: $ORIGIN is for the dynamic loader, not the shell.
        as_needed "$d" patchelf --set-rpath '$ORIGIN' "$f" || return 1
      done < <(llama_bin_files "$d") ;;
  esac
  log "rewrote library paths in $d to the binary's own directory"
}

# libs_resolve <llama-server> — 0 when its llama/ggml libraries load.
libs_resolve() {
  local bin="$1"
  case "$(uname -s)" in
    Darwin) "$bin" --version >/dev/null 2>&1 ;;
    *)
      command -v ldd >/dev/null 2>&1 || { "$bin" --version >/dev/null 2>&1; return; }
      ! ldd "$bin" 2>&1 | grep -E 'lib(llama|ggml|mtmd)[^ ]* => not found' >/dev/null ;;
  esac
}
