"""Tests for ccc_scripts/bench — the benchmark harness.

Covers the pure logic only: the air-gap guard, target discovery, and report
formatting. Nothing here starts a server or touches a GPU, so it is safe to run
alongside a live stack.
"""
from __future__ import annotations

import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(_paths.REPO / "ccc_scripts"))
from bench import netio, report, targets  # noqa: E402


# ── air-gap guard ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "::1", "127.0.0.53"])
def test_loopback_hosts_are_allowed(host):
    netio._check_loopback(host)  # must not raise


@pytest.mark.parametrize("host", ["8.8.8.8", "0.0.0.0", "192.168.1.5", "10.0.0.1"])
def test_non_loopback_addresses_are_refused(host):
    """The whole air-gap guarantee rests on this. 0.0.0.0 counts as off-box."""
    with pytest.raises(netio.NonLoopbackError):
        netio._check_loopback(host)


def test_unresolvable_host_is_refused_not_assumed_safe():
    with pytest.raises(netio.NonLoopbackError):
        netio._check_loopback("no-such-host.invalid")


def test_guard_runs_before_connect(monkeypatch):
    """A refused host must never reach HTTPConnection."""
    called = []
    monkeypatch.setattr(netio.http.client, "HTTPConnection",
                        lambda *a, **k: called.append(a))
    with pytest.raises(netio.NonLoopbackError):
        netio._conn("8.8.8.8", 80, 1.0)
    assert called == []


# ── target discovery ─────────────────────────────────────────────────────────

def _config(tmp_path: Path, agents: list[dict]) -> Path:
    path = tmp_path / "swarm-config.json"
    path.write_text(json.dumps({"agents": agents}), encoding="utf-8")
    return path


def test_agents_collapse_to_one_target_per_server_group(tmp_path):
    """Four agents behind one port are one server, not four benchmark targets."""
    path = _config(tmp_path, [
        {"name": "a", "port": 8086, "engine": "llama", "server_group": "coder7b",
         "model": "/m/coder.gguf"},
        {"name": "b", "port": 8086, "engine": "llama", "server_group": "coder7b",
         "model": "/m/coder.gguf"},
        {"name": "c", "port": 8084, "engine": "llama", "server_group": "phi",
         "model": "/m/phi.gguf"},
    ])
    found = targets.discover("llama", path)
    assert [t.server_group for t in found] == ["phi", "coder7b"]
    assert sorted(found[1].agents) == ["a", "b"]
    assert found[1].model_name == "coder.gguf"


def test_missing_backend_defaults_to_llama(tmp_path):
    path = _config(tmp_path, [{"name": "a", "port": 8084, "model": "/m/x.gguf"}])
    assert len(targets.discover("llama", path)) == 1


def test_non_string_backend_is_an_error_not_a_fallback(tmp_path):
    """The coordinator 400s this; discovery must not quietly treat it as llama."""
    path = _config(tmp_path, [{"name": "a", "port": 8084, "backend": 7}])
    with pytest.raises(ValueError, match="non-string"):
        targets.discover("llama", path)


def test_device_none_marks_the_group_cpu_pinned(tmp_path):
    path = _config(tmp_path, [
        {"name": "r", "port": 8088, "engine": "llama", "server_group": "reason",
         "model": "/m/r.gguf", "extra_args": ["--device", "none"]},
        {"name": "g", "port": 8086, "engine": "llama", "server_group": "coder",
         "model": "/m/c.gguf", "extra_args": []},
    ])
    by_group = {t.server_group: t for t in targets.discover("llama", path)}
    assert by_group["reason"].cpu_pinned is True
    assert by_group["coder"].cpu_pinned is False


def test_vllm_and_llama_targets_do_not_bleed_into_each_other(tmp_path):
    path = _config(tmp_path, [
        {"name": "a", "port": 8084, "engine": "llama", "model": "/m/x.gguf"},
        {"name": "b", "port": 8000, "engine": "vllm", "model": "/m/vllm/y"},
    ])
    assert [t.port for t in targets.discover("llama", path)] == [8084]
    assert [t.port for t in targets.discover("vllm", path)] == [8000]


def test_no_targets_for_engine_raises_with_a_useful_message(tmp_path):
    path = _config(tmp_path, [{"name": "a", "port": 8084, "engine": "llama"}])
    with pytest.raises(ValueError, match="no vllm targets"):
        targets.discover("vllm", path)


# ── placement split: llama-gpu / llama-cpu ───────────────────────────────────

def _mixed(tmp_path: Path) -> Path:
    return _config(tmp_path, [
        {"name": "r", "port": 8088, "engine": "llama", "server_group": "reason",
         "model": "/m/r.gguf", "extra_args": ["--device", "none"]},
        {"name": "g", "port": 8086, "engine": "llama", "server_group": "coder",
         "model": "/m/c.gguf", "extra_args": []},
    ])


def test_llama_gpu_selects_only_gpu_groups(tmp_path):
    found = targets.discover("llama-gpu", _mixed(tmp_path))
    assert [t.server_group for t in found] == ["coder"]


def test_llama_cpu_selects_only_cpu_groups(tmp_path):
    """The whole point of the target: it must NOT inherit the skip-CPU default."""
    found = targets.discover("llama-cpu", _mixed(tmp_path))
    assert [t.server_group for t in found] == ["reason"]
    assert found[0].cpu_pinned is True


def test_bare_llama_still_returns_both_placements(tmp_path):
    found = targets.discover("llama", _mixed(tmp_path))
    assert {t.server_group for t in found} == {"coder", "reason"}


def test_llama_cpu_on_an_all_gpu_roster_names_what_it_found(tmp_path):
    """An empty result must explain itself, not look like a missing config."""
    path = _config(tmp_path, [
        {"name": "g", "port": 8086, "engine": "llama", "server_group": "coder",
         "model": "/m/c.gguf", "extra_args": []},
    ])
    with pytest.raises(ValueError, match="no CPU llama groups"):
        targets.discover("llama-cpu", path)


def test_cpu_workloads_are_shorter_but_use_the_same_prompts():
    """Same prompt text keeps prefill comparable; only the generation cap differs."""
    from bench.engines import openai_chat as oc
    assert set(oc.CPU_WORKLOADS) == set(oc.WORKLOADS)
    for name, work in oc.CPU_WORKLOADS.items():
        assert work["prompt"] == oc.WORKLOADS[name]["prompt"]
        assert work["max_tokens"] < oc.WORKLOADS[name]["max_tokens"]


# ── report helpers ───────────────────────────────────────────────────────────

def test_median_skips_none_rather_than_counting_it_as_zero():
    """A run with no first token is missing, not infinitely fast."""
    rows = [{"t": 1.0}, {"t": None}, {"t": 3.0}]
    assert report.median(rows, "t") == 2.0


def test_median_of_nothing_is_zero_not_a_crash():
    assert report.median([{"t": None}], "t") == 0.0


def test_failures_collects_every_error_with_a_label():
    rows = [{"mode": "flat", "rep": 1, "errors": ["boom"]},
            {"mode": "router", "rep": 2, "errors": []}]
    fails = report.failures(rows)
    assert len(fails) == 1 and "flat" in fails[0] and "boom" in fails[0]


def test_table_renders_aligned_columns():
    out = report.table(["a", "bb"], [["x", 1.5]], aligns=["l", "r"])
    lines = out.splitlines()
    assert lines[0].startswith("a")
    assert "1.50" in lines[2]
