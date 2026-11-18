"""Per-OS model root when MATRIX_MODEL_DIR is unset.

The path comes from DATA/config/stack-defaults.json, the same table
path_expand.cpp reads through the generated header.
"""
from __future__ import annotations

from .stack_defaults import model_dir


def default_model_dir() -> str:
    return model_dir()
