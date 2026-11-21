"""Sampling filters sent with every chat request, whatever the engine.

llama-server filters the next-token distribution by default (top_k 40,
top_p 0.95, min_p 0.05) before sampling at the agent's temperature;
mlx_lm.server and vLLM apply none, so their agents sampled from the whole
vocabulary and small 4-bit models collapsed into one repeated word at 0.7.
Sending them explicitly gives every engine the same sampling and stops llama
agents depending on llama-server's defaults.
Mirrors COMPUTE/cpp/yyyyy/cpp_core/src/sampling_filters.h; keep them in step.
"""
from __future__ import annotations

SAMPLING_FILTERS: dict[str, float | int] = {"top_k": 40, "top_p": 0.95, "min_p": 0.05}


def apply(payload: dict) -> dict:
    """Add the filters to an OpenAI-style payload in place; keys already set win."""
    for key, value in SAMPLING_FILTERS.items():
        payload.setdefault(key, value)
    return payload
