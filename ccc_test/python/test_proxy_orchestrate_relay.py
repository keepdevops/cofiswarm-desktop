"""The proxy's /api/orchestrate/stream relay must not swallow sidecar failures.

Regression: the relay committed 200 text/event-stream before calling the Python
sidecar and copied whatever came back. A sidecar refusal (the memory guard's
HTTP 503 "insufficient host memory") arrived as a 200 stream whose body was the
plain text "503: …" — no SSE event — so the UI's reader treated the end of the
stream as `done` and showed an empty, apparently successful run. An unreachable
sidecar produced an empty 200 stream the same way.

A fake sidecar stands in for the Python one; the proxy runs from a temp project
root, bound to loopback, so nothing on the host is touched.
"""
import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import json
import os
import signal
import socket
import subprocess
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

PROXY_BIN = _paths.YYYYY / 'proxy'
PORT = 13903
SIDECAR_PORT = 13904
BODY = {'prompt': 'hi', 'mode': 'tree_of_thought', 'params': {}}


class _Sidecar(BaseHTTPRequestHandler):
    """Answers /api/orchestrate/stream per the class-level `reply` setting."""
    reply = 'ok'

    def do_POST(self):  # noqa: N802 — http.server API
        self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if _Sidecar.reply == '503':
            msg = b"503: insufficient host memory for 'tree_of_thought': 9.8 GB free"
            self.send_response(503)
            self.send_header('Content-Type', 'text/plain')
            self.send_header('Content-Length', str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            return
        frames = (b'event: token\ndata: {"agent_id":"a","text":"hello"}\n\n'
                  b'event: done\ndata: [DONE]\n\n')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(frames)))
        self.end_headers()
        self.wfile.write(frames)

    def log_message(self, *_):
        return


def _stream():
    r = urllib.request.Request(f'http://127.0.0.1:{PORT}/api/orchestrate/stream',
                               data=json.dumps(BODY).encode(),
                               headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(r, timeout=15) as resp:
        return resp.status, resp.read().decode('utf-8', 'replace')


def _events(text):
    out = []
    for frame in text.split('\n\n'):
        ev, data = None, None
        for line in frame.splitlines():
            if line.startswith('event:'):
                ev = line[6:].strip()
            elif line.startswith('data:'):
                data = line[5:].strip()
        if ev:
            out.append((ev, data))
    return out


def _start_proxy(tmp_path):
    (tmp_path / 'swarm-config.json').write_text(
        json.dumps({'agents': [], 'coordinator': {}, 'ui': {}}))
    env = {**os.environ, 'MATRIX_PROJECT_ROOT': str(tmp_path), 'MATRIX_PROXY_PORT': str(PORT),
           'MATRIX_BIND_HOST': '127.0.0.1', 'ORCH_SIDECAR_PORT': str(SIDECAR_PORT),
           'MATRIX_ACTIVE_CONFIG': str(tmp_path / 'swarm-config.json')}
    log = open(tmp_path / 'proxy.log', 'wb')
    proc = subprocess.Popen([str(PROXY_BIN)], env=env, stdout=log, stderr=subprocess.STDOUT,
                            preexec_fn=os.setsid)
    for _ in range(80):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', PORT)) == 0:
                return proc, log
        time.sleep(0.1)
    proc.kill()
    pytest.fail('proxy did not start:\n' + (tmp_path / 'proxy.log').read_text())


@pytest.fixture
def relay(tmp_path):
    if not PROXY_BIN.exists():
        pytest.skip(f'proxy binary not found at {PROXY_BIN}; run `npm run build:bin`')
    proc, log = _start_proxy(tmp_path)
    try:
        yield tmp_path
    finally:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        proc.wait(timeout=5)
        log.close()


@pytest.fixture
def sidecar():
    srv = ThreadingHTTPServer(('127.0.0.1', SIDECAR_PORT), _Sidecar)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        yield _Sidecar
    finally:
        _Sidecar.reply = 'ok'
        srv.shutdown()
        srv.server_close()


def test_sidecar_refusal_becomes_sse_error(relay, sidecar):
    sidecar.reply = '503'
    status, text = _stream()
    evs = _events(text)
    errors = [d for e, d in evs if e == 'error']
    assert len(errors) == 1, text
    err = json.loads(errors[0])
    assert err['status'] == 503
    assert 'insufficient host memory' in err['error']
    assert err['agent_id'] is None
    # The run is closed explicitly so the UI never waits on it.
    assert evs[-1][0] == 'done'
    assert '[orchestrate/stream] sidecar returned HTTP 503' in (relay / 'proxy.log').read_text()


def test_unreachable_sidecar_becomes_sse_error(relay):
    # No fake sidecar bound on SIDECAR_PORT.
    status, text = _stream()
    errors = [d for e, d in _events(text) if e == 'error']
    assert len(errors) == 1, text
    assert 'unreachable' in json.loads(errors[0])['error']


def test_successful_stream_passes_through_unchanged(relay, sidecar):
    status, text = _stream()
    assert status == 200
    evs = _events(text)
    assert [e for e, _ in evs] == ['token', 'done']
    assert json.loads(evs[0][1])['text'] == 'hello'
