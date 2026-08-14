"""Benchmark harness for the Matrix swarm.

Three independent targets, deliberately separated so a number can always be
attributed to one layer:

  engine llama  — a llama.cpp `llama-server` process, hit directly on its own
                  port. Coordinator bypassed entirely.
  engine vllm   — a vLLM OpenAI server, same treatment.
  modes         — the C++ coordinator's dispatch modes (flat / pipeline /
                  cascade / router) through /api/architect/stream.

The split matters because the layers fail differently: an engine benchmark
measures decode throughput and prompt-eval cost for one model on one port, while
a mode benchmark measures fan-out topology and is dominated by whichever agent
in the roster is slowest. Mixing them produces a number that explains nothing.

Run:  python3 -m bench engine --engine llama
      python3 -m bench modes

Air-gapped by construction
--------------------------
This package is designed to run on a machine with no network at all:

  * stdlib only — nothing to `pip install`, so no package index is ever
    contacted, and the harness cannot break because a wheel was unavailable.
  * `netio` is the sole module that opens a socket, and every connection passes
    `_check_loopback`. A host resolving to anything but a loopback address
    raises `NonLoopbackError` before `connect()`; unresolvable names are refused
    too. There is no override flag, deliberately.
  * no model, tokenizer or config is ever resolved by name. The engine
    benchmarks read ports and local weight paths out of `swarm-config.json` and
    ask the already-running server what it has loaded. Nothing here can trigger
    a HuggingFace fetch — see `engines.vllm` for the offline env vars that keep
    the *server* honest too.
  * no telemetry, no result upload. Output goes to stdout and to a JSONL file
    under a path you pass in.
"""
from __future__ import annotations

__all__ = ["__version__"]

__version__ = "1.0.0"
