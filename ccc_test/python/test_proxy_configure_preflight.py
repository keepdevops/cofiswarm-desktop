"""A launch whose model fails pre-flight must fail BEFORE any side effect.

Regression: handle_configure wrote the active config, reset every port to
"pending" and killed the old servers, and only then validated models. A missing
model returned 400 but left /api/configure/status "pending" forever (the UI's
launch looked hung) and tore down the running swarm.

The proxy runs from a temp project root with a temp active config whose only
server sits on an unused port, so nothing on the host is ever touched.
"""
import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import json
import os
import signal
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

PROXY_BIN = _paths.YYYYY / 'proxy'
PORT = 13902
OLD_PORT, NEW_PORT = 18990, 18991


def _req(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(f'http://127.0.0.1:{PORT}{path}', data=data, method=method,
                               headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            return resp.status, json.loads(resp.read() or b'{}')
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b'{}')


@pytest.fixture
def proxy(tmp_path):
    if not PROXY_BIN.exists():
        pytest.skip(f'proxy binary not found at {PROXY_BIN}; run `npm run build:bin`')
    (tmp_path / 'swarm-config.json').write_text(
        json.dumps({'agents': [], 'coordinator': {}, 'ui': {}}))
    active = tmp_path / 'active.json'
    active.write_text(json.dumps({'agents': [{
        'name': 'old', 'port': OLD_PORT, 'backend': 'llama', 'engine': 'llama',
        'model': str(tmp_path / 'old.gguf'), 'context': 1024}],
        'coordinator': {}, 'ui': {}}))
    env = {**os.environ, 'MATRIX_PROJECT_ROOT': str(tmp_path), 'MATRIX_PROXY_PORT': str(PORT),
           'MATRIX_ACTIVE_CONFIG': str(active), 'MATRIX_MODEL_DIR': str(tmp_path / 'models')}
    log = open(tmp_path / 'proxy.log', 'wb')
    proc = subprocess.Popen([str(PROXY_BIN)], env=env, stdout=log, stderr=subprocess.STDOUT,
                            preexec_fn=os.setsid)
    for _ in range(80):
        try:
            _req('GET', '/api/configure/status'); break
        except OSError:
            time.sleep(0.1)
    else:
        proc.kill(); pytest.fail('proxy did not start:\n' + (tmp_path / 'proxy.log').read_text())
    try:
        yield active
    finally:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        proc.wait(timeout=5)
        log.close()


def test_missing_model_fails_before_side_effects(proxy, tmp_path):
    before = proxy.read_text()
    status, body = _req('POST', '/api/configure', {'agents': [{
        'name': 'a', 'port': NEW_PORT, 'backend': 'llama', 'engine': 'llama',
        'model': str(tmp_path / 'missing.gguf'), 'context': 1024}]})
    assert status == 400, body
    assert body['port'] == NEW_PORT
    # The running swarm's config is untouched…
    assert proxy.read_text() == before
    # …and no port is left "pending" for a launch that already failed.
    _, st = _req('GET', '/api/configure/status')
    assert st['active'] is False
    assert 'pending' not in st['ports'].values(), st
