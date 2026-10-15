"""C++ binary (re)build helper for the launcher.

The production build entry point is ``npm run build:bin`` (and build-dist.sh
for the shipped tarball), which copies
``ccc_scripts/yyyyy/build_cpp_binaries.sh`` into the C++ source tree and runs it
there so the script's ``ROOT=$(dirname)/..`` resolves to
``ccc_code/cpp/yyyyy`` (where ``cpp_core/src`` lives). Running the script from
anywhere else makes ``ROOT`` wrong and the build fails.

This module mirrors that one working path so the launcher can auto-rebuild when
sources are newer than the deployed binary, then installs the fresh binaries
into ``bin_dir`` (codesigned on macOS — an unsigned coordinator/proxy is
SIGKILLed on arm64 with "Code Signature Invalid").
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
from pathlib import Path

logger = logging.getLogger(__name__)

# Source tree the build script expects as its ROOT (see module docstring).
_CPP_ROOT_REL = ("ccc_code", "cpp", "yyyyy")
_BUILD_SCRIPT_REL = ("ccc_scripts", "yyyyy", "build_cpp_binaries.sh")
_BINARIES = ("coordinator", "proxy", "matrix_config_service")


def _newer_sources(cpp_src: Path, binary_mtime: float) -> list[Path]:
    """C++ sources modified after the deployed binary was built."""
    return [
        p for p in cpp_src.rglob("*")
        if p.suffix in (".cpp", ".h", ".c") and p.stat().st_mtime > binary_mtime
    ]


def _codesign(binary: Path) -> None:
    """Ad-hoc codesign on macOS; unsigned arm64 binaries are SIGKILLed."""
    if os.uname().sysname != "Darwin":
        return
    rc = subprocess.run(
        ["codesign", "--force", "--sign", "-", str(binary)],
        capture_output=True, text=True,
    )
    if rc.returncode != 0:
        # Non-fatal: the binary may still run if already validly signed, but
        # surface it loudly so a SIGKILL later is traceable to this.
        logger.error("codesign failed for %s rc=%d: %s",
                     binary, rc.returncode, rc.stderr.strip())


def rebuild_if_stale(repo: Path, bin_dir: Path, env: dict[str, str]) -> int:
    """Rebuild + install the C++ binaries if any source is newer than the
    deployed proxy. Returns 0 on success/no-op, non-zero on a fatal build error.
    """
    cpp_root = repo.joinpath(*_CPP_ROOT_REL)
    cpp_src = cpp_root / "cpp_core" / "src"
    proxy_bin = bin_dir / "proxy"
    if not cpp_src.is_dir() or not proxy_bin.is_file():
        return 0  # source tree or deployed binary absent — nothing to compare

    stale = _newer_sources(cpp_src, proxy_bin.stat().st_mtime)
    if not stale:
        return 0

    print(f"C++ sources changed ({len(stale)} file(s)) — rebuilding ...")
    script_src = repo.joinpath(*_BUILD_SCRIPT_REL)
    if not script_src.is_file():
        logger.error("build script missing: %s", script_src)
        print(f"FATAL: {script_src} not found — cannot rebuild")
        return 2

    # Run the script from inside the C++ root so its ROOT resolves correctly.
    work = cpp_root / "_distbuild"
    work.mkdir(parents=True, exist_ok=True)
    try:
        script = work / script_src.name
        shutil.copy2(script_src, script)
        rc = subprocess.run(["bash", str(script)], cwd=work, env=env).returncode
        if rc != 0:
            logger.error("auto-rebuild failed rc=%d", rc)
            print("FATAL: C++ rebuild failed — check cpp_core build errors")
            return 2
    finally:
        shutil.rmtree(work, ignore_errors=True)

    # Install fresh binaries into bin_dir (skip when bin_dir IS the build root).
    bin_dir.mkdir(parents=True, exist_ok=True)
    for name in _BINARIES:
        built = cpp_root / name
        dest = bin_dir / name
        if not built.is_file():
            logger.error("expected build output missing: %s", built)
            print(f"FATAL: {built} not produced by build")
            return 2
        if built.resolve() != dest.resolve():
            shutil.copy2(built, dest)
        _codesign(dest)

    print("Rebuild complete.")
    return 0
