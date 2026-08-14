"""Per-engine benchmarks that bypass the coordinator entirely.

Each engine module hits a serving process on its own port, so the numbers here
are the engine's, uncontaminated by dispatch topology, roster size or the
proxy. `openai_chat` holds everything the two engines genuinely share — both
speak the OpenAI `/v1/chat/completions` streaming protocol — while `llama` and
`vllm` add the parts that differ: health/model discovery, native metrics names,
and how a port is recognised as belonging to that engine at all.
"""
from __future__ import annotations

__all__ = ["llama", "openai_chat", "vllm"]
