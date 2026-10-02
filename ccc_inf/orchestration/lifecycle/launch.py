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

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]


def _source_env_file(path: Path) -> dict[str, str]:
    """Run `bash -c 'source <path> && env'` to capture exported vars."""
    if not path.is_file():
        return {}
    try:
        out = subprocess.run(
            ["bash", "-c", f"set -a; source {path}; env"],
            capture_output=True, text=True, check=True,
        )
    except subprocess.CalledProcessError as exc:
        logger.error("sourcing %s failed: %s", path, exc)
        return {}
    env: dict[str, str] = {}
    for line in out.stdout.splitlines():
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k] = v
    return env


def _spawn(cmd: list[str], log_path: Path, env: dict[str, str]) -> int:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_fp = open(log_path, "ab")
    proc = subprocess.Popen(
        cmd,
        stdout=log_fp,
        stderr=subprocess.STDOUT,
        cwd=REPO,
        env=env,
        start_new_session=True,  # detach from this terminal
    )
    return proc.pid


def _bus_enabled(env: dict[str, str]) -> bool:
    return env.get("MATRIX_ZMQ_BUS", "").strip().lower() in ("1", "true", "yes", "on")


def _find_or_build_broker(repo: Path, bin_dir: Path, env: dict[str, str]) -> Path | None:
    """Locate the zmq_broker binary; build the zmq-bridge component if absent.

    Search order: MATRIX_BIN_DIR/zmq_broker (deployed), then the zmq-bridge
    CMake build tree. Returns the path, or None if it can't be produced.
    """
    src = repo / "ccc_code" / "cpp" / "zmq-bridge"
    candidates = [bin_dir / "zmq_broker", src / "build" / "zmq_broker"]
    for c in candidates:
        if c.is_file() and os.access(c, os.X_OK):
            return c
    if not (src / "CMakeLists.txt").is_file():
        logger.error("zmq-bridge sources not found at %s — cannot build broker", src)
        return None
    build = src / "build"
    print("Building zmq_broker (bus enabled, binary missing) ...")
    for cmd in (["cmake", "-S", str(src), "-B", str(build)],
                ["cmake", "--build", str(build), "--target", "zmq_broker", "-j"]):
        if subprocess.run(cmd, cwd=repo, env=env).returncode != 0:
            logger.error("zmq_broker build step failed: %s", " ".join(cmd))
            print("FATAL: zmq_broker build failed — run brew install zeromq cppzmq pkgconf")
            return None
    broker = build / "zmq_broker"
    return broker if broker.is_file() else None


def _start_zmq_broker(repo: Path, bin_dir: Path, logs: Path,
                      env: dict[str, str], pid_file: Path) -> None:
    """Start the ZMQ bus broker (XSUB:5560 / XPUB:5561) when the bus is on.

    Must come up before the coordinator so the publisher's first frames aren't
    dropped. Stale brokers on 5560/5561 are cleared first; the pid is recorded
    in matrix.pids so brewctl shutdown tears it down.
    """
    from ._proc import lsof_pids_on_port, kill_pids

    broker_bin = _find_or_build_broker(repo, bin_dir, env)
    if broker_bin is None:
        print("WARNING: bus enabled but zmq_broker unavailable — coordinator will "
              "fall back to SSE-only (reducer WARNs, join() backstops).")
        return
    for port in (5560, 5561):
        stale = lsof_pids_on_port(port)
        if stale:
            print(f"Stopping stale zmq_broker on :{port} (pid={stale}) ...")
            kill_pids(stale)
    time.sleep(0.2)
    print("Starting zmq_broker (XSUB:5560 / XPUB:5561) ...")
    broker_pid = _spawn([str(broker_bin)], logs / "zmq_broker.log", env)
    with pid_file.open("a") as f:
        f.write(f"{broker_pid}\n")
    time.sleep(0.3)  # let the broker bind before the coordinator publishes


def _already_running(pid_file: Path) -> list[int]:
    """Return live PIDs from a previous launch, or empty list if none."""
    if not pid_file.is_file():
        return []
    live: list[int] = []
    for line in pid_file.read_text().splitlines():
        line = line.strip()
        if not line.isdigit():
            continue
        pid = int(line)
        try:
            os.kill(pid, 0)
            live.append(pid)
        except ProcessLookupError:
            pass
        except PermissionError:
            live.append(pid)  # process exists, owned by another user
    return live


def run_launch() -> int:
    print("=" * 60)
    print("SWARM MATRIX starting")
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

    logs = REPO / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    pid_file = logs / "matrix.pids"

    live = _already_running(pid_file)
    if live:
        print(f"FATAL: Matrix Swarm is already running (pids={live}).")
        print("       Run 'brewctl shutdown' first, then relaunch.")
        logger.error("launch aborted — existing instance pids=%s", live)
        return 1

    pid_file.write_text("")  # reset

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

    # Kill any stale proxy on port 3002 so the freshest binary always runs.
    # This also handles the case where the binary was rebuilt after last launch.
    from ._proc import lsof_pids_on_port, kill_pids
    stale = lsof_pids_on_port(3002)
    if stale:
        print(f"Stopping stale proxy (pid={stale}) ...")
        survivors = kill_pids(stale)
        if survivors:
            logger.error("stale proxy pids still alive after kill: %s", survivors)
        else:
            time.sleep(0.5)  # let port unbind

    # Sprint 60: start the ZMQ bus broker before the coordinator so the
    # publisher's first frames land. Gated on MATRIX_ZMQ_BUS (matrix-env.sh).
    if _bus_enabled(env):
        _start_zmq_broker(REPO, bin_dir, logs, env, pid_file)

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
        stale_coord = lsof_pids_on_port(int(env.get("MATRIX_COORDINATOR_PORT", "8000")))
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
    proxy_pid = _spawn([str(proxy_bin)], logs / "proxy.log", env)
    with pid_file.open("a") as f:
        f.write(f"{proxy_pid}\n")

    # CRA + WDS v5 patch shim — same call the bash launcher made.
    patch_script = REPO / "ccc_scripts" / "ensure-react-scripts-patch.mjs"
    if patch_script.is_file() and shutil.which("node"):
        rc = subprocess.run(["node", str(patch_script)], cwd=REPO, env=env).returncode
        if rc != 0:
            logger.error("ensure-react-scripts-patch.mjs failed rc=%d", rc)
            print("FATAL: react-scripts patch failed — run npm install")
            return 3

    # MS-144: Python mlx-coordinator (:3003) decommissioned for /api/mlx/*.
    # MS-142: thin orchestrate sidecar still needed for /api/orchestrate*.
    # Kill any stale :3003 process before starting the fresh sidecar.
    orch_port = int(env.get("ORCH_SIDECAR_PORT", "3003"))
    stale_mlx = lsof_pids_on_port(orch_port)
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
        [python, "-m", "orchestration.mlx_coordinator.sidecar", "--port", str(orch_port)],
        logs / "orch_sidecar.log",
        env,
    )
    with pid_file.open("a") as f:
        f.write(f"{sidecar_pid}\n")
    time.sleep(0.5)  # give sidecar time to bind before proxy starts forwarding

    # Session file workspace sidecar (:8002) — backs the CodeMirror editor's
    # open/save/copy against per-session sandboxed directories. Browser-direct
    # loopback (like RAG :8001), so no proxy forwarding needed.
    files_port = int(env.get("FILES_SIDECAR_PORT", "8002"))
    stale_files = lsof_pids_on_port(files_port)
    if stale_files:
        print(f"Stopping stale process on :{files_port} ...")
        if kill_pids(stale_files):
            logger.warning("stale :%d pids still alive", files_port)
        else:
            time.sleep(0.3)
    print(f"Starting files sidecar (:{files_port}) ...")
    files_pid = _spawn(
        [python, "-m", "orchestration.files.service", "--port", str(files_port)],
        logs / "files_sidecar.log",
        env,
    )
    with pid_file.open("a") as f:
        f.write(f"{files_pid}\n")

    # Bring up the model engines now so a headless `brewctl up` is fully usable
    # without the UI. Idempotent + non-fatal: see _configure.configure_engines.
    from ._configure import configure_engines
    proxy_port = int(env.get("MATRIX_PROXY_PORT", "3002"))
    configure_engines(REPO, proxy_port)

    print("Starting UI (npm start) ...")
    npm = shutil.which("npm") or "npm"
    ui_pid = _spawn([npm, "start"], logs / "ui.log", env)
    with pid_file.open("a") as f:
        f.write(f"{ui_pid}\n")

    print(f"proxy pid={proxy_pid}  ui pid={ui_pid}")
    print("SWARM MATRIX started -> http://localhost:3000")
    print("=" * 60)
    return 0
