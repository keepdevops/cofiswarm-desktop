"""brewctl launch — start proxy + UI (npm start) in background.

Sources scripts/matrix-env.sh if present so model paths and conda env vars
are inherited just like the bash launcher.
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import BinaryIO

from cari_store import AgentLogsRepo, SwarmConfigRepo
from cari_store.pidfile_repo import PidfileRepo

from ._owned import owned_pids_on_port, stack_port
from ._proc import kill_pids

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]


def _source_env_file(path: Path) -> dict[str, str]:
    """Run `bash -c 'set -a; source <path>; env -0'` to capture exported vars.

    `set -a` exports the file's shell functions too (llama-bin.sh's
    default_llama_server), and `env` prints them as multi-line BASH_FUNC_*%%
    entries. Splitting on newlines kept only the first line of the body, so
    every /bin/sh the proxy later ran failed to import the truncated function.
    NUL-separated output keeps multi-line values whole; functions are dropped.
    """
    if not path.is_file():
        return {}
    try:
        out = subprocess.run(
            ["bash", "-c", f"set -a; source {path}; env -0"],
            capture_output=True, text=True, check=True,
        )
    except subprocess.CalledProcessError as exc:
        logger.error("sourcing %s failed: %s", path, exc)
        return {}
    env: dict[str, str] = {}
    for entry in out.stdout.split("\0"):
        if "=" not in entry:
            continue
        k, v = entry.split("=", 1)
        if k.startswith("BASH_FUNC_"):
            continue
        env[k] = v
    return env


def _spawn(cmd: list[str], log_fp: BinaryIO, env: dict[str, str]) -> int:
    """Start `cmd` detached, output appended to `log_fp` (from the logs repo)."""
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=log_fp,
            stderr=subprocess.STDOUT,
            cwd=REPO,
            env=env,
            start_new_session=True,  # detach from this terminal
        )
    finally:
        log_fp.close()  # the child holds its own copy of the descriptor
    return proc.pid


def _already_running(pids: PidfileRepo) -> list[int]:
    """Return live PIDs from a previous launch, or empty list if none."""
    live: list[int] = []
    for pid in pids.pids():
        try:
            os.kill(pid, 0)
            live.append(pid)
        except ProcessLookupError:
            logger.debug("pid %d exited before the liveness check", pid)
        except PermissionError:
            live.append(pid)  # process exists, owned by another user
    return live


def run_launch(pids: PidfileRepo | None = None, logs: AgentLogsRepo | None = None) -> int:
    """Start the stack. `pids` and `logs` are injected by tests; production
    builds them here at the edge, from REPO/logs."""
    print("=" * 60)
    print("COFISWARM starting")
    print(f"ROOT = {REPO}")

    env = dict(os.environ)
    env_overlay = _source_env_file(REPO / "ccc_scripts" / "matrix-env.sh")
    env.update(env_overlay)

    # The proxy/coordinator read swarm-config.json, config/ and agent_logs/ from
    # MATRIX_PROJECT_ROOT. Without it they fall back to argv[0]'s directory, which
    # is the (parked) binary dir (e.g. zzzzzz/) and has no project data — so
    # /api/swarm-config 500s. Project data lives at REPO (also the spawn cwd), so
    # pin it there unless the operator has set it explicitly.
    env.setdefault("MATRIX_PROJECT_ROOT", str(REPO))

    # Coordinator/proxy binaries: dist/bin, the shipped layout `npm run build:bin`
    # installs to, so dev runs what ships. MATRIX_BIN_DIR (e.g. matrix-env.sh)
    # overrides it for a parked build such as zzzzzz/; relative resolves to REPO.
    _bin = env.get("MATRIX_BIN_DIR", "").strip()
    if _bin:
        bin_dir = Path(_bin).expanduser()
        if not bin_dir.is_absolute():
            bin_dir = REPO / bin_dir
    else:
        bin_dir = REPO / "dist" / "bin"
    print(f"Binary dir: {bin_dir}")

    logs = logs or AgentLogsRepo.launcher_in_project(REPO)
    logs.ensure_dir()
    pids = pids or PidfileRepo.in_logs(logs.dir)

    live = _already_running(pids)
    if live:
        print(f"FATAL: Matrix Swarm is already running (pids={live}).")
        print("       Run 'brewctl shutdown' first, then relaunch.")
        logger.error("launch aborted — existing instance pids=%s", live)
        return 1

    pids.reset()

    proxy_bin = bin_dir / "proxy"
    if not proxy_bin.is_file() or not os.access(proxy_bin, os.X_OK):
        logger.error("proxy binary missing or not executable: %s", proxy_bin)
        print(f"FATAL: {proxy_bin} not found — run 'npm run build:bin'")
        return 2

    # Auto-rebuild + install the C++ binaries if any source is newer than the
    # deployed proxy. The build lives in _build.rebuild_if_stale so it runs the
    # build script from the one location where its ROOT resolves correctly.
    from ._build import rebuild_if_stale
    rc = rebuild_if_stale(REPO, bin_dir, env)
    if rc != 0:
        return rc

    # Kill any stale proxy on the proxy port so the freshest binary always runs.
    # This also handles the case where the binary was rebuilt after last launch.
    stale = owned_pids_on_port(stack_port("MATRIX_PROXY_PORT", env))
    if stale:
        print(f"Stopping stale proxy (pid={stale}) ...")
        survivors = kill_pids(stale)
        if survivors:
            logger.error("stale proxy pids still alive after kill: %s", survivors)
        else:
            time.sleep(0.5)  # let port unbind

    # The coordinator is spawned exclusively by /api/configure
    # (proxy_configure_spawn_coordinator), which binds it to the active config and
    # owns its lifecycle. We deliberately do NOT pre-spawn a bare coordinator here:
    # a no-config instance reads swarm-config.json and double-binds :8000 via
    # SO_REUSEPORT alongside the configure-spawned --config one, so the kernel
    # routes some requests to it and it probes the default (now-dead) ports. We
    # still clear any stale coordinator from a previous run so configure starts
    # clean, and warn early if the binary is missing.
    coord_bin = bin_dir / "coordinator"
    if coord_bin.is_file() and os.access(coord_bin, os.X_OK):
        stale_coord = owned_pids_on_port(stack_port("MATRIX_COORDINATOR_PORT", env))
        if stale_coord:
            print(f"Stopping stale coordinator (pid={stale_coord}) ...")
            survivors = kill_pids(stale_coord)
            if survivors:
                logger.error("stale coordinator pids still alive after kill: %s", survivors)
            else:
                time.sleep(0.5)  # let :8000 unbind before configure respawns
    else:
        logger.warning("coordinator binary missing — MLX and inference routes unavailable")

    print("Starting proxy ...")
    proxy_pid = _spawn([str(proxy_bin)], logs.open_append("proxy"), env)
    pids.append(proxy_pid)

    # MS-144: Python mlx-coordinator (:3003) decommissioned for /api/mlx/*.
    # MS-142: thin orchestrate sidecar still needed for /api/orchestrate*.
    # Kill any stale :3003 process before starting the fresh sidecar.
    orch_port = stack_port("ORCH_SIDECAR_PORT", env)
    stale_mlx = owned_pids_on_port(orch_port)
    if stale_mlx:
        print(f"Stopping stale process on :{orch_port} ...")
        survivors = kill_pids(stale_mlx)
        if survivors:
            logger.warning("stale :%d pids still alive: %s", orch_port, survivors)
        else:
            time.sleep(0.3)

    python = shutil.which("python3") or shutil.which("python") or "python3"
    print(f"Starting orchestrate sidecar (:{orch_port}) ...")
    sidecar_pid = _spawn(
        [python, "-m", "orchestration.orchestrate.sidecar", "--port", str(orch_port)],
        logs.open_append("orch_sidecar"),
        env,
    )
    pids.append(sidecar_pid)
    time.sleep(0.5)  # give sidecar time to bind before proxy starts forwarding

    # Bring up the model engines now so a headless `brewctl up` is fully usable
    # without the UI. Idempotent + non-fatal: see _configure.configure_engines.
    from ._configure import configure_engines
    proxy_port = stack_port("MATRIX_PROXY_PORT", env)
    env.setdefault("VITE_PROXY_PORT", str(proxy_port))
    env.setdefault("VITE_API_BASE", f"http://127.0.0.1:{proxy_port}/api")
    env.setdefault("VITE_MLX_API_BASE", f"http://127.0.0.1:{proxy_port}/api/mlx")
    configure_engines(SwarmConfigRepo.in_project(REPO), proxy_port)

    print("Starting UI (npm start) ...")
    npm = shutil.which("npm") or "npm"
    ui_pid = _spawn([npm, "start"], logs.open_append("ui"), env)
    pids.append(ui_pid)

    print(f"proxy pid={proxy_pid}  ui pid={ui_pid}")
    ui_port = stack_port("MATRIX_UI_PORT", env)
    print(f"COFISWARM started -> http://localhost:{ui_port}")
    print("=" * 60)
    return 0
