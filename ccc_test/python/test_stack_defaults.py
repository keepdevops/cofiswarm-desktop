"""The port, path, and ownership tables agree with ccc_config/stack-defaults.json."""
import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import json
import os
import subprocess
from pathlib import Path

from orchestration.lifecycle import _owned
from orchestration.llama_bin import platform_default_llama_server
from orchestration.model_dir import default_model_dir
from orchestration.stack_defaults import table
from orchestration.stack_ports import PORT_DEFAULTS, stack_port

REPO = _paths.REPO
JSON = REPO / "ccc_config" / "stack-defaults.json"


def test_generated_copies_match_json():
    proc = subprocess.run(
        ["python3", str(REPO / "ccc_scripts" / "gen_stack_defaults.py"), "--check"],
        cwd=REPO, capture_output=True, text=True, check=False,
    )
    assert proc.returncode == 0, proc.stderr


def test_python_ports_and_alias():
    data = table()
    assert PORT_DEFAULTS == {entry["name"]: entry["default"] for entry in data["ports"]}
    assert stack_port("ORCH_SIDECAR_PORT", {}) == 3003
    assert stack_port("ORCH_SIDECAR_PORT", {"MLX_COORD_PORT": "3010"}) == 3010
    assert stack_port(
        "ORCH_SIDECAR_PORT",
        {"ORCH_SIDECAR_PORT": "3011", "MLX_COORD_PORT": "3010"},
    ) == 3011
    assert stack_port("RAG_INGEST_PORT", {"RAG_INGEST_PORT": "nope"}) == 8001


def test_paths_follow_the_table():
    data = json.loads(JSON.read_text(encoding="utf-8"))
    assert platform_default_llama_server() == data["prefix"] + data["llamaServer"]["suffix"]
    assert default_model_dir() == data["modelDir"]["default"]
    assert "/opt/matrix/models" in data["modelDir"]["legacy"]
    assert data["dynamicPortBase"] == 8080


def test_ownership_pattern_keeps_the_boundary():
    slots = _owned.SLOTS_DIR
    assert _owned.OWNED_LLAMA_PATTERN.endswith("( |$)")
    assert _owned.is_owned(f"llama-server --slot-save-path {slots} --fit off")
    assert _owned.is_owned(f"python -X matrix_owner={slots} -m mlx_lm.server")
    assert not _owned.is_owned(f"llama-server --slot-save-path {slots}2")


def test_shell_and_node_read_the_same_defaults():
    blocked = {entry["name"] for entry in table()["ports"]}
    for entry in table()["ports"]:
        blocked.update(entry.get("aliases") or [])
    env = {k: v for k, v in os.environ.items()
           if k not in blocked and not k.startswith("MATRIX_")}
    shell = subprocess.run(
        ["bash", "-c",
         '. ccc_scripts/stack-ports.sh; '
         '. ccc_scripts/llama-bin.sh; '
         '. ccc_scripts/model-dir.sh; '
         '. ccc_scripts/mlx-env.sh; '
         'printf "%s\\n" "$(stack_port ORCH_SIDECAR_PORT "$ORCH_SIDECAR_PORT_DEFAULT" "$ORCH_SIDECAR_PORT_ALIAS")"; '
         'MLX_COORD_PORT=3010; '
         'printf "%s\\n" "$(stack_port ORCH_SIDECAR_PORT "$ORCH_SIDECAR_PORT_DEFAULT" "$ORCH_SIDECAR_PORT_ALIAS")"; '
         'unset MLX_COORD_PORT; '
         'printf "%s\\n" "$(default_llama_server)"; '
         'printf "%s\\n" "$(default_model_dir)"; '
         'printf "%s\\n" "$(apply_slots_pattern "$OWNED_LLAMA_PATTERN" "dir.with")"; '
         'mlx_env_candidates'],
        cwd=REPO, capture_output=True, text=True, check=False, env=env,
    )
    assert shell.returncode == 0, shell.stderr
    lines = shell.stdout.splitlines()
    assert lines[0] == "3003"
    assert lines[1] == "3010"
    data = table()
    assert lines[2] == data["prefix"] + data["llamaServer"]["suffix"]
    assert lines[3] == data["modelDir"]["default"]
    assert lines[4] == "llama-server.*--slot-save-path dir.with( |$)"
    assert any(line.endswith("/envs/matrix-mlx") for line in lines[5:])

    node = subprocess.run(
        ["node", "--input-type=module", "-e",
         "import { stackPort, DYNAMIC_PORT_BASE } from './ccc_scripts/bin/stack-ports.mjs';"
         "process.env.MLX_COORD_PORT = '3010';"
         "delete process.env.ORCH_SIDECAR_PORT;"
         "console.log(stackPort('MATRIX_PROXY_PORT'));"
         "console.log(stackPort('ORCH_SIDECAR_PORT'));"
         "console.log(DYNAMIC_PORT_BASE);"],
        cwd=REPO, capture_output=True, text=True, check=False, env=env,
    )
    assert node.returncode == 0, node.stderr
    assert node.stdout.splitlines() == ["3002", "3010", "8080"]
