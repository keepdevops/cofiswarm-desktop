"""The port sweep must kill only this stack's own listeners.

`lsof -ti :PORT` returned clients connected to a port as well as the listener,
and shutdown killed every pid it got — a browser tab on the UI, or a foreign
service holding the port, such as Docker Desktop publishing a container port.

Stand-ins: small Python listeners on ephemeral ports. One carries this repo's
path on its command line (ours), one does not (foreign); a third process only
holds a client connection to ours.
"""
import subprocess
import sys
import time

from orchestration.lifecycle import _owned
from orchestration.lifecycle._proc import lsof_pids_on_port
from orchestration.stack_ports import PORT_DEFAULTS

_SERVE = (
    "import socket,sys,time\n"
    "s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)\n"
    "s.bind(('127.0.0.1',0)); s.listen(); print(s.getsockname()[1], flush=True)\n"
    "c=[]\n"
    "while True: c.append(s.accept())\n"
)
_CLIENT = (
    "import socket,sys,time\n"
    "c=socket.create_connection(('127.0.0.1',int(sys.argv[1]))); print('up', flush=True)\n"
    "time.sleep(60)\n"
)


def _listener(*marker: str) -> tuple[subprocess.Popen, int]:
    p = subprocess.Popen([sys.executable, "-c", _SERVE, *marker],
                         stdout=subprocess.PIPE, text=True)
    return p, int(p.stdout.readline())


def test_sweep_kills_only_our_listeners():
    ours, ours_port = _listener(f"{_owned.REPO}/stand-in-service")
    foreign, foreign_port = _listener("/opt/someone-else/service")
    client = subprocess.Popen([sys.executable, "-c", _CLIENT, str(ours_port)],
                              stdout=subprocess.PIPE, text=True)
    procs = (ours, foreign, client)
    try:
        assert client.stdout.readline().strip() == "up"
        time.sleep(0.2)

        # Listeners only: the connected client is not "on" the port.
        assert lsof_pids_on_port(ours_port) == [ours.pid]
        assert client.pid not in lsof_pids_on_port(ours_port)

        # Ownership: ours is selected, the foreign listener is left alone.
        assert _owned.owned_pids_on_port(ours_port) == [ours.pid]
        assert _owned.owned_pids_on_port(foreign_port) == []
    finally:
        for p in procs:
            p.kill()
            p.wait(timeout=5)


def test_stack_ports_follow_overrides():
    env = {"MATRIX_UI_PORT": "4000", "MATRIX_PROXY_PORT": "4002", "RAG_INGEST_PORT": "nope"}
    ports = _owned.stack_ports(env)
    assert ports[:2] == [4000, 4002]
    assert PORT_DEFAULTS["RAG_INGEST_PORT"] in ports  # malformed value falls back
    assert 3000 not in ports and 3002 not in ports
    assert len(ports) == 6          # UI, proxy, orchestrate, coordinator, RAG, files


def test_is_owned_rejects_lookalikes():
    assert _owned.is_owned(f"{_owned.BIN_DIR}/proxy")
    assert _owned.is_owned(f"llama-server -m m --slot-save-path {_owned.SLOTS_DIR} --fit off")
    assert _owned.is_owned("python -m orchestration.files.service --port 8002")
    assert not _owned.is_owned(f"llama-server --slot-save-path {_owned.SLOTS_DIR}2")
    assert not _owned.is_owned(f"{_owned.REPO}2/dist/bin/proxy")
    assert not _owned.is_owned("/Applications/Docker.app/Contents/MacOS/com.docker.backend")
