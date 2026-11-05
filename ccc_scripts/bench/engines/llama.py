"""llama.cpp / `llama-server` benchmark — the server hit directly on its port.

The coordinator, the proxy and the agent roster are all out of the picture here:
this measures one llama-server process serving one GGUF.

llama-server reports its own `timings` block on the final streaming frame
(`prompt_per_second`, `predicted_per_second`, and the millisecond counts behind
them). Those are preferred over anything timed client-side, because they exclude
HTTP framing and the harness's own scheduling. The client-side TTFT is still
recorded alongside, since that is what a caller actually waits for and the
server has no view of it.
"""
from __future__ import annotations

import json
import logging
from typing import Any

from .. import netio
from ..targets import Target
from . import openai_chat

logger = logging.getLogger(__name__)

HOST = "127.0.0.1"


def describe(target: Target, host: str = HOST) -> dict:
    """What is this server actually running? Read from the server, not the config.

    The config says what was *requested*; a server that fell back to fewer
    offloaded layers, or was started by hand against a different GGUF, will
    disagree. Benchmarks get labelled with what is loaded.
    """
    info: dict[str, Any] = {"loaded_model": None, "n_ctx": None, "reachable": False}
    try:
        models = netio.get_json(host, target.port, "/v1/models", timeout=5.0)
        entries = models.get("models") or models.get("data") or []
        if entries:
            info["loaded_model"] = entries[0].get("model") or entries[0].get("id")
        info["reachable"] = True
    except (netio.HttpError, OSError) as exc:
        logger.warning("%s: /v1/models unreachable: %s", target.label, exc)
        return info

    try:
        props = netio.get_json(host, target.port, "/props", timeout=5.0)
        settings = props.get("default_generation_settings") or {}
        info["n_ctx"] = settings.get("n_ctx") or props.get("n_ctx")
    except (netio.HttpError, OSError) as exc:
        # Non-fatal: /props is a label, not a measurement.
        logger.warning("%s: /props unavailable: %s", target.label, exc)
    return info


def _server_timings(host: str, port: int, model: str, prompt: str,
                    max_tokens: int, temperature: float) -> dict:
    """Run one completion, keeping llama-server's own `timings` block.

    `openai_chat.stream_completion` does the timing; this re-reads the final
    frame for the server-side numbers, which the shared helper does not know
    about because vLLM has no equivalent field.
    """
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    timings: dict = {}
    try:
        for _elapsed, _event, data in netio.sse_events(host, port,
                                                       "/v1/chat/completions", body):
            if data.strip() == "[DONE]":
                continue
            try:
                frame = json.loads(data)
            except json.JSONDecodeError as exc:
                logger.warning("skipping unparseable SSE frame: %s", exc)
                continue
            if frame.get("timings"):
                timings = frame["timings"]
    except (netio.HttpError, OSError) as exc:
        logger.warning("timings probe on %s:%s failed: %s", host, port, exc)
    return timings


def run(target: Target, reps: int = 3, concurrency: tuple[int, ...] | None = None,
        host: str = HOST, warmup: bool = True) -> list[dict]:
    """Benchmark one llama-server. Returns one row per (workload, rep) plus sweeps.

    Defaults adapt to placement when the caller does not override them. A
    CPU-pinned group gets shorter generations and a shallower concurrency sweep:
    it has no batching engine behind it and `--parallel 1` is typical, so a wide
    sweep would measure a queue rather than the server.
    """
    workloads = (openai_chat.CPU_WORKLOADS if target.cpu_pinned
                 else openai_chat.WORKLOADS)
    if concurrency is None:
        concurrency = (1, 2) if target.cpu_pinned else (1, 4)

    rows: list[dict] = []
    info = describe(target, host)
    if not info["reachable"]:
        return [{
            "target": target.label, "engine": "llama", "model": target.model_name,
            "errors": [f"{host}:{target.port} not reachable — is the stack up?"],
        }]

    model_id = info["loaded_model"] or target.model or "default"
    logger.info("%s: benchmarking %s (n_ctx=%s, cpu_pinned=%s)",
                target.label, info["loaded_model"], info["n_ctx"], target.cpu_pinned)

    if warmup:
        # First request pays KV-cache allocation and slot setup; without this it
        # lands entirely on rep 1 and skews the median of a 3-rep run.
        openai_chat.stream_completion(host, target.port, model_id,
                                      "Warm up.", max_tokens=16)

    for wname, work in workloads.items():
        for rep in range(1, reps + 1):
            row = openai_chat.stream_completion(
                host, target.port, model_id, work["prompt"], work["max_tokens"])
            row.update(target=target.label, engine="llama", kind="serial",
                       model=target.model_name, workload=wname, rep=rep,
                       cpu_pinned=target.cpu_pinned, concurrency=1,
                       placement="cpu" if target.cpu_pinned else "gpu",
                       max_tokens=work["max_tokens"])
            rows.append(row)
            logger.info("  %s %s rep%d: ttft=%.3fs %.1f tok/s decode",
                        target.label, wname, rep, row["ttft_s"] or -1,
                        row["decode_tok_s"])

    med = workloads["medium"]
    timings = _server_timings(host, target.port, model_id,
                              med["prompt"], med["max_tokens"], 0.7)
    if timings:
        rows.append({
            "target": target.label, "engine": "llama", "kind": "server_timings",
            "model": target.model_name, "workload": "medium",
            "prompt_per_s": timings.get("prompt_per_second"),
            "predicted_per_s": timings.get("predicted_per_second"),
            "prompt_ms": timings.get("prompt_ms"),
            "predicted_ms": timings.get("predicted_ms"),
            "cache_n": timings.get("cache_n"),
            "errors": [],
        })

    for n in concurrency:
        if n <= 1:
            continue
        work = workloads["medium"]
        sweep = openai_chat.concurrent_sweep(
            lambda _i: openai_chat.stream_completion(
                host, target.port, model_id, work["prompt"], work["max_tokens"]),
            n, warmup=warmup)
        sweep.pop("runs", None)
        sweep.update(target=target.label, engine="llama", kind="concurrent",
                     model=target.model_name, workload="medium",
                     cpu_pinned=target.cpu_pinned,
                     placement="cpu" if target.cpu_pinned else "gpu")
        rows.append(sweep)
        logger.info("  %s concurrency=%d: %.1f tok/s aggregate",
                    target.label, n, sweep["aggregate_tok_s"])

    return rows
