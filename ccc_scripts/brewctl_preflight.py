"""Fail fast, with the fix, when brewctl runs under the wrong interpreter.

brewctl's `#!/usr/bin/env python3` resolves to whatever env is active. In
matrix-vllm (the vLLM backend env) or a bare venv the control-plane packages
are missing, and the first import died as a traceback deep in
orchestration.telemetry — then, one package later, in another module.
cofiswarm-2-launch.sh guards against this; calling brewctl directly did not.

Checked before anything from `orchestration` is imported. The list is what
brewctl itself loads at startup (measured with --help in vllm-env); the rest
of ccc_inf/orchestration/requirements.txt is only needed by the services.
"""
from __future__ import annotations

import importlib.util
import os
import sys

# pip name for each import name, for the message
REQUIRED = {"structlog": "structlog", "prometheus_client": "prometheus-client",
            "asyncpg": "asyncpg"}


def missing_packages() -> list[str]:
    return [pip for mod, pip in REQUIRED.items() if importlib.util.find_spec(mod) is None]


def require_control_plane() -> None:
    missing = missing_packages()
    if not missing:
        return
    env = os.environ.get("CONDA_DEFAULT_ENV")
    prefix = os.environ.get("CONDA_PREFIX", "")
    if not env:
        where = "no conda env active"
    elif prefix and os.path.realpath(sys.prefix) != os.path.realpath(prefix):
        # The env is active but PATH resolved python3 somewhere else.
        where = f"conda env {env} is active, but this python3 is not its interpreter"
    else:
        where = f"conda env {env}"
    print(
        f"brewctl: this Python is missing {', '.join(missing)}.\n"
        f"  interpreter: {sys.executable} ({where})\n"
        "  brewctl runs in the control-plane env `vllm-env`:\n"
        "      conda activate vllm-env\n"
        "  (create it with `conda env create -f environment.yml`, or\n"
        "  environment-linux.yml on Linux). `matrix-vllm` is the vLLM backend\n"
        "  env, not the control plane — the names are easy to mix up.",
        file=sys.stderr,
    )
    sys.exit(2)
