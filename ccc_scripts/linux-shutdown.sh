
# ccc_inf/orchestration/lifecycle/shutdown.py

import os
import platform
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import List, Optional

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _pids_matching(pattern: str) -> List[int]:
    """Return PIDs whose command line matches the given regex-ish pattern."""
    try:
        out = subprocess.check_output(
            ["pgrep", "-f", pattern], text=True, stderr=subprocess.DEVNULL
        )
        return [int(p) for p in out.split() if p.strip()]
    except (subprocess.CalledProcessError, FileNotFoundError, ValueError):
        return []


def _kill_pids(pids: List[int], name: str = "", force: bool = False) -> None:
    if not pids:
        return
    sig = signal.SIGKILL if force else signal.SIGTERM
    label = f" ({name})" if name else ""
    print(f"  stopping{label}: pids={pids}")
    for pid in pids:
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            pass
        except PermissionError:
            print(f"    [warn] cannot signal pid {pid}")


def _free_port(port: int) -> None:
    """Kill anything still holding a TCP port (Linux-friendly)."""
    try:
        # fuser is the most reliable on Linux; falls back to ss/lsof if needed
        result = subprocess.run(
            ["fuser", "-k", f"{port}/tcp"],
            capture_output=True,
            text=True,
        )
        if result.returncode == 0 and result.stdout.strip():
            print(f"  port {port} still holds pids=[{result.stdout.strip()}]; killing")
    except FileNotFoundError:
        # fallback: ss + kill
        try:
            out = subprocess.check_output(
                ["ss", "-ltnp", f"sport = :{port}"], text=True, stderr=subprocess.DEVNULL
            )
            for line in out.splitlines():
                if "pid=" in line:
                    pid = int(line.split("pid=")[1].split(",")[0])
                    print(f"  port {port} still holds pids=[{pid}]; killing")
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
        except Exception:
            pass


def _unload_launchd(plist: Path) -> None:
    """macOS only – unload a launchd plist if it exists."""
    if platform.system() != "Darwin":
        return
    if not plist.exists():
        return
    try:
        subprocess.run(
            ["launchctl", "unload", str(plist)],
            check=False,
            capture_output=True,
        )
        print(f"  unloaded launchd plist: {plist.name}")
    except FileNotFoundError:
        pass  # launchctl missing (shouldn't happen on Darwin)


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

def run_shutdown(
    launchd_plist: Optional[Path] = None,
    extra_patterns: Optional[List[str]] = None,
) -> int:
    """
    Gracefully stop the whole stack.

    Works on both Linux and macOS.
    """
    print("=" * 60)

    # 1. Known process groups (order matters – stop UI / clients first)
    patterns = [
        ("npm start (UI)", r"npm start|node.*serve.*3000"),
        ("serve 3000", r"serve.*3000"),
        ("matrix-project/proxy", r"matrix-project/proxy"),
        ("matrix-project/coordinator", r"matrix-project/coordinator"),
        ("llama-server", r"llama-server|llama_server"),
        ("mlx_lm", r"mlx_lm|mlx-lm"),
        ("orchestrate sidecar", r"orchestrate.*sidecar|ccc.*orchestrate"),
        ("files sidecar", r"files.*sidecar|ccc.*files"),
        ("zmq broker", r"zmq.*broker|ccc.*broker"),
    ]
    if extra_patterns:
        patterns.extend(extra_patterns)

    for name, pat in patterns:
        pids = _pids_matching(pat)
        _kill_pids(pids, name=name)

    # 2. Give processes a moment to exit cleanly
    time.sleep(0.8)

    # 3. Force-kill anything still alive
    for name, pat in patterns:
        pids = _pids_matching(pat)
        _kill_pids(pids, name=name, force=True)

    # 4. Free the ports that were observed in the original logs
    for port in (3000, 3002):
        _free_port(port)

    # 5. Platform-specific service cleanup
    if launchd_plist is not None:
        _unload_launchd(launchd_plist)
    # (Add systemd --user stop here later if you ever ship a unit file)

    print("=" * 60)
    print("  shutdown complete")
    return 0


# ---------------------------------------------------------------------------
# CLI entry (if this file is executed directly)
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    # Adjust the path to your real plist if you keep one for macOS
    PLIST = Path.home() / "Library/LaunchAgents/com.cofiswarm.plist"
    sys.exit(run_shutdown(launchd_plist=PLIST))
