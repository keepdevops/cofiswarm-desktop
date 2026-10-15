"""Per-OS model root when MATRIX_MODEL_DIR is unset.

Must match cpp_core/src/config/path_expand.cpp platform_default_model_dir.
The coordinator and these sidecars resolve model paths independently, so a
disagreement sends them to different directories.
"""
from __future__ import annotations

import platform


def default_model_dir() -> str:
    if platform.system() == "Darwin":
        return "/Users/Shared/llama/models"
    return "/opt/matrix/models"
