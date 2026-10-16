"""vLLM benchmark — the vLLM OpenAI server hit directly on its port.

Same shape as the llama module so the two are comparable row for row, with three
differences that are real rather than cosmetic:

  * Model id comes from `/v1/models` and must be sent back verbatim. vLLM
    validates the `model` field against what it loaded and 404s on a mismatch,
    where llama-server ignores it entirely.
  * There is no per-request `timings` block. The server-side view comes from the
    Prometheus `/metrics` endpoint instead, which is cumulative — sampled before
    and after so the delta belongs to this run.
  * Concurrency is the point of vLLM, not a footnote. Continuous batching means
    the aggregate curve is the number worth having; a serial-only benchmark
    understates it badly.

AIR-GAP: vLLM will try to reach HuggingFace if it is ever asked to resolve a
repo id or a missing tokenizer. This module never sends one — the model id is
whatever the running server reports. To keep the *server* offline too, launch it
with HF_HUB_OFFLINE=1 and TRANSFORMERS_OFFLINE=1 (see OFFLINE_ENV below) and
point it at a local directory of safetensors; `proxy_validate_vllm.cpp` already
rejects a bare HF id and a .gguf path.
"""
from __future__ import annotations

import logging
import re

from .. import netio
from ..targets import Target
from . import openai_chat

logger = logging.getLogger(__name__)

HOST = "127.0.0.1"

# Export these before launching the vLLM server on a disconnected machine.
# Documented here rather than set by this module, because the harness benchmarks
# a server it did not start and must not pretend otherwise.
OFFLINE_ENV = {
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "VLLM_NO_USAGE_STATS": "1",   # suppress vLLM's usage telemetry
    "DO_NOT_TRACK": "1",
}

# Cumulative counters worth diffing across a run.
METRIC_KEYS = (
    "vllm:num_requests_running",
    "vllm:num_requests_waiting",
    "vllm:gpu_cache_usage_perc",
    "vllm:prompt_tokens_total",
    "vllm:generation_tokens_total",
)


def describe(target: Target, host: str = HOST) -> dict:
    """Ask the server what it loaded. The returned id is required on every call."""
    info: dict = {"loaded_model": None, "max_model_len": None, "reachable": False}
    try:
        models = netio.get_json(host, target.port, "/v1/models", timeout=10.0)
    except (netio.HttpError, OSError) as exc:
        logger.warning("%s: /v1/models unreachable: %s", target.label, exc)
        return info
    entries = models.get("data") or models.get("models") or []
    if not entries:
        logger.warning("%s: /v1/models returned no entries", target.label)
        return info
    info["loaded_model"] = entries[0].get("id") or entries[0].get("model")
    info["max_model_len"] = entries[0].get("max_model_len")
    info["reachable"] = True
    return info


def scrape_metrics(host: str, port: int) -> dict:
    """Sample the Prometheus endpoint. Missing metrics are omitted, not zeroed."""
    text = netio.get_text(host, port, "/metrics", timeout=10.0)
    if not text:
        return {}
    out: dict[str, float] = {}
    for line in text.splitlines():
        if line.startswith("#") or not line.strip():
            continue
        match = re.match(r"^([a-zA-Z_:][\w:]*)(\{[^}]*\})?\s+([-\d.eE+]+)$", line)
        if not match:
            continue
        name, _labels, value = match.groups()
        if name in METRIC_KEYS:
            try:
                out[name] = out.get(name, 0.0) + float(value)
            except ValueError:
                logger.warning("unparseable metric value for %s: %r", name, value)
    return out


def _metric_delta(before: dict, after: dict) -> dict:
    """Difference the cumulative counters; report gauges at their final value."""
    delta = {}
    for key in METRIC_KEYS:
        if key not in after:
            continue
        if key.endswith("_total"):
            delta[key] = after[key] - before.get(key, 0.0)
        else:
            delta[key] = after[key]
    return delta


def run(target: Target, reps: int = 3, concurrency: tuple[int, ...] = (1, 4, 8),
        host: str = HOST, warmup: bool = True) -> list[dict]:
    """Benchmark one vLLM server. Returns one row per (workload, rep) plus sweeps."""
    rows: list[dict] = []
    info = describe(target, host)
    if not info["reachable"]:
        return [{
            "target": target.label, "engine": "vllm", "model": target.model_name,
            "errors": [
                f"{host}:{target.port} not reachable. vLLM is not running — "
                "launch a vLLM profile with ./ccc_scripts/cofiswarm-2-launch.sh --profile NAME"
            ],
        }]

    # Required verbatim: vLLM 404s a model id it did not load.
    model_id = info["loaded_model"]
    logger.info("%s: benchmarking %s (max_model_len=%s)",
                target.label, model_id, info["max_model_len"])

    if warmup:
        openai_chat.stream_completion(host, target.port, model_id,
                                      "Warm up.", max_tokens=16)

    before = scrape_metrics(host, target.port)

    for wname, work in openai_chat.WORKLOADS.items():
        for rep in range(1, reps + 1):
            row = openai_chat.stream_completion(
                host, target.port, model_id, work["prompt"], work["max_tokens"])
            row.update(target=target.label, engine="vllm", kind="serial",
                       model=target.model_name, workload=wname, rep=rep,
                       concurrency=1)
            rows.append(row)
            logger.info("  %s %s rep%d: ttft=%.3fs %.1f tok/s decode",
                        target.label, wname, rep, row["ttft_s"] or -1,
                        row["decode_tok_s"])

    for n in concurrency:
        if n <= 1:
            continue
        work = openai_chat.WORKLOADS["medium"]
        sweep = openai_chat.concurrent_sweep(
            lambda _i: openai_chat.stream_completion(
                host, target.port, model_id, work["prompt"], work["max_tokens"]),
            n, warmup=warmup)
        sweep.pop("runs", None)
        sweep.update(target=target.label, engine="vllm", kind="concurrent",
                     model=target.model_name, workload="medium")
        rows.append(sweep)
        logger.info("  %s concurrency=%d: %.1f tok/s aggregate",
                    target.label, n, sweep["aggregate_tok_s"])

    after = scrape_metrics(host, target.port)
    delta = _metric_delta(before, after)
    if delta:
        rows.append({
            "target": target.label, "engine": "vllm", "kind": "metrics",
            "model": target.model_name, "errors": [], **delta,
        })
    else:
        logger.warning("%s: no vLLM metrics scraped (/metrics empty or absent)",
                       target.label)
    return rows
