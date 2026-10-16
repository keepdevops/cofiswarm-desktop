"""Tests for scripts/build_swarm_config.py."""
from __future__ import annotations

import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import json
import os
import platform
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(_paths.REPO / "ccc_scripts"))
import build_swarm_config  # noqa: E402
import host_profile  # noqa: E402

ROOT = _paths.REPO
SCRIPT = ROOT / "ccc_scripts" / "build_swarm_config.py"
AGENTS_DIR = ROOT / "ccc_config" / "agents"
COORD_FILE = ROOT / "ccc_config" / "coordinator.json"


def run_generator(root: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--root", str(root)],
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture
def staged_repo(tmp_path: Path) -> Path:
    """Copy ccc_config/ + ccc_scripts/ into tmp_path so the generator runs in isolation."""
    (tmp_path / "ccc_config").mkdir()
    (tmp_path / "ccc_config" / "agents").mkdir()
    (tmp_path / "ccc_scripts").mkdir()
    (tmp_path / "ccc_ui" / "public").mkdir(parents=True)

    for src in AGENTS_DIR.glob("*.json"):
        (tmp_path / "ccc_config" / "agents" / src.name).write_text(src.read_text())
    (tmp_path / "ccc_config" / "coordinator.json").write_text(COORD_FILE.read_text())
    (tmp_path / "ccc_scripts" / "build_swarm_config.py").write_text(SCRIPT.read_text())
    return tmp_path


def test_generator_produces_expected_structure(staged_repo: Path) -> None:
    result = run_generator(staged_repo)
    assert result.returncode == 0, result.stderr

    out = json.loads((staged_repo / "swarm-config.json").read_text())
    assert {"agents", "coordinator", "ui"}.issubset(out.keys())
    assert len(out["agents"]) == len(list(AGENTS_DIR.glob("*.json")))

    # agent_id is an internal per-file key and must be stripped.
    for agent in out["agents"]:
        assert "agent_id" not in agent
        assert "name" in agent

    # swarm-config.json is the only file written: no public/ mirror (the UI
    # reads the roster from the proxy) and no per-profile copies.
    assert sorted(p.name for p in staged_repo.glob("swarm-config*.json")) == ["swarm-config.json"]
    assert not list((staged_repo / "ccc_ui" / "public").iterdir())


def test_profile_without_activate_writes_nothing(staged_repo: Path) -> None:
    rosters = staged_repo / "ccc_config" / "rosters" / "tiny"
    rosters.mkdir(parents=True)
    # A profile file carries placement only; identity stays in ccc_config/agents.
    from swarm_profiles import IDENTITY_FIELDS
    src = sorted(AGENTS_DIR.glob("*.json"))[0]
    placement = {k: v for k, v in json.loads(src.read_text()).items() if k not in IDENTITY_FIELDS}
    (rosters / src.name).write_text(json.dumps(placement))
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--root", str(staged_repo), "--profile", "tiny"],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode == 0, result.stderr
    assert not list(staged_repo.glob("swarm-config*.json"))
    assert not list((staged_repo / "ccc_ui" / "public").iterdir())


@pytest.mark.parametrize("extra", [[], ["--stock"]], ids=["bare", "stock"])
def test_stock_build_keeps_the_live_control_plane(staged_repo: Path, extra: list) -> None:
    """The live file's coordinator block holds every mode and preset saved at
    runtime. A stock build used to rewrite the whole file from coordinator.json,
    silently deleting them; it must swap `agents` only, as --activate does."""
    live = {
        "agents": [{"name": "stale", "port": 9999, "model": "/x.gguf"}],
        "coordinator": {"modes": {"saved-mode": {"agents": ["a"]}},
                        "presets": {"saved-preset": {"x": 1}}},
        "ui": {"theme": "dark"},
        "rag": {"embedder": "mlx"},
    }
    (staged_repo / "swarm-config.json").write_text(json.dumps(live))
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--root", str(staged_repo), *extra],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode == 0, result.stderr

    out = json.loads((staged_repo / "swarm-config.json").read_text())
    for section in ("coordinator", "ui", "rag"):
        assert out[section] == live[section], section
    assert len(out["agents"]) == len(list(AGENTS_DIR.glob("*.json")))
    assert "stale" not in {a["name"] for a in out["agents"]}


def test_stock_build_refuses_an_unreadable_live_file(staged_repo: Path) -> None:
    (staged_repo / "swarm-config.json").write_text("{not json")
    result = run_generator(staged_repo)
    assert result.returncode != 0
    assert (staged_repo / "swarm-config.json").read_text() == "{not json"


def test_generator_output_is_deterministic(staged_repo: Path) -> None:
    assert run_generator(staged_repo).returncode == 0
    first = (staged_repo / "swarm-config.json").read_bytes()
    assert run_generator(staged_repo).returncode == 0
    assert (staged_repo / "swarm-config.json").read_bytes() == first


def test_generator_fails_on_agent_missing_name(staged_repo: Path) -> None:
    bad = staged_repo / "ccc_config" / "agents" / "broken.json"
    bad.write_text(json.dumps({"agent_id": "broken", "engine": "llama"}))
    result = run_generator(staged_repo)
    assert result.returncode != 0
    assert "missing 'name'" in result.stderr


def test_generator_fails_when_agents_dir_empty(staged_repo: Path) -> None:
    for f in (staged_repo / "ccc_config" / "agents").glob("*.json"):
        f.unlink()
    result = run_generator(staged_repo)
    assert result.returncode != 0
    assert "no agent files" in result.stderr


def test_generator_matches_committed_agent_tree(staged_repo: Path) -> None:
    """The real ccc_config/agents/ tree regenerates without semantic drift.

    Runs against staged_repo, which copies the REAL agent files into tmp_path,
    rather than against ROOT. Coverage is identical — the same committed agent
    tree is the input either way — but the generator no longer writes the
    working tree's swarm-config.json.
    Those are live runtime config: the proxy serves them and the UI reads them,
    so `pytest` was quietly rewriting the running stack's roster mid-run. They
    are gitignored, so nothing showed up in git status to hint at it.

    Renamed from test_generator_matches_committed_output because there is no
    committed output to match — swarm-config.json is generated and ignored. The
    input is what is committed, and that is what this checks.
    """
    result = run_generator(staged_repo)
    assert result.returncode == 0, result.stderr
    out = json.loads((staged_repo / "swarm-config.json").read_text())
    names_from_files = sorted(
        json.loads(p.read_text())["name"] for p in AGENTS_DIR.glob("*.json")
    )
    assert sorted(a["name"] for a in out["agents"]) == names_from_files


# ---------------------------------------------------------------------------
# Unit tests for pure functions in build_swarm_config
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# MATRIX_MODEL_DIR default — three implementations that must give one answer
# ---------------------------------------------------------------------------
# build_swarm_config.py, orchestration/manager.py and cpp_core/src/matrix_env.cpp
# each resolve model paths independently. A disagreement is silent: the loser
# looks in a directory that has no models and reports an empty roster rather
# than an error.
#
# matrix_env.cpp no longer inlines the path: it calls
# platform_default_model_dir(). The literal below is that default on every OS
# (/opt/cofiswarm-desktop/models). An empty string is never valid — manager.py
# used to return "" on Linux and then setdefault it into the environment.

@pytest.mark.parametrize("system", ["Darwin", "Linux"])
def test_default_model_dir_is_os_neutral(system):
    # Must stay in lockstep with platform_default_model_dir
    # (config/path_expand.cpp), which matrix_env.cpp uses. The two resolve
    # model paths independently and have to agree — on every OS alike.
    with patch("platform.system", return_value=system):
        result = build_swarm_config._default_model_dir()
    assert result == "/opt/cofiswarm-desktop/models"


@pytest.mark.parametrize("system", ["Darwin", "Linux"])
def test_default_model_dir_is_never_empty(system):
    """The default must be a real absolute path, never "".

    manager.py returned "" on Linux, and the module-level
    os.environ.setdefault("MATRIX_MODEL_DIR", ...) then wrote that in as an
    empty-but-PRESENT value. Every later
    os.environ.get("MATRIX_MODEL_DIR", "<fallback>") in a process that imported
    it therefore got "" instead of its own fallback, collapsing absolute model
    paths to bare "/embed/model.gguf". Only the C++ escaped it, because
    matrix_env.cpp's getenv_or treats empty as unset.
    """
    from orchestration import manager, model_dir

    # Both modules once carried their own copy and disagreed. They now import
    # the one shared definition; keep it that way.
    assert manager.default_model_dir is model_dir.default_model_dir
    assert build_swarm_config._default_model_dir is model_dir.default_model_dir

    with patch("platform.system", return_value=system):
        value = model_dir.default_model_dir()
    assert value, f"default_model_dir() is empty on {system}"
    assert value.startswith("/"), f"default_model_dir() is not absolute on {system}: {value!r}"


def test_default_model_dir_matches_this_host():
    """Unpatched, on the machine actually running the suite."""
    assert build_swarm_config._default_model_dir() == host_profile.expected_model_dir(), (
        f"host is {host_profile.describe()}")


def test_load_json_parses_valid_file(tmp_path):
    f = tmp_path / "data.json"
    f.write_text(json.dumps({"key": "value"}))
    assert build_swarm_config.load_json(f) == {"key": "value"}


def test_load_json_raises_on_missing_file(tmp_path):
    with pytest.raises(OSError):
        build_swarm_config.load_json(tmp_path / "nonexistent.json")


def test_load_json_raises_on_invalid_json(tmp_path):
    f = tmp_path / "bad.json"
    f.write_text("{not valid")
    with pytest.raises(json.JSONDecodeError):
        build_swarm_config.load_json(f)


def test_load_agents_exits_on_unresolved_env_var(tmp_path):
    agents_dir = tmp_path / "agents"
    agents_dir.mkdir()
    (agents_dir / "bot.json").write_text(json.dumps({
        "name": "bot",
        "model": "${UNSET_VAR_XYZ}/model.gguf",
        "system_prompt": "you are a bot",
        "context": 2048,
        "max_tokens": 64,
        "engine": "llama",
    }))
    # Ensure the env var is NOT set.
    env = {k: v for k, v in os.environ.items() if k != "UNSET_VAR_XYZ"}
    with patch.dict(os.environ, env, clear=True):
        with pytest.raises(SystemExit):
            build_swarm_config.load_agents(agents_dir)


def test_load_agents_expands_matrix_model_dir(tmp_path):
    agents_dir = tmp_path / "agents"
    agents_dir.mkdir()
    (agents_dir / "coder.json").write_text(json.dumps({
        "name": "coder",
        "model": "${MATRIX_MODEL_DIR}/coder.gguf",
        "system_prompt": "code",
        "context": 2048,
        "max_tokens": 64,
        "engine": "llama",
    }))
    with patch.dict(os.environ, {"MATRIX_MODEL_DIR": "/shared/models"}):
        agents = build_swarm_config.load_agents(agents_dir)
    assert agents[0]["model"] == "/shared/models/coder.gguf"


def test_load_agents_strips_agent_id_key(tmp_path):
    agents_dir = tmp_path / "agents"
    agents_dir.mkdir()
    (agents_dir / "reviewer.json").write_text(json.dumps({
        "agent_id": "reviewer",
        "name": "reviewer",
        "model": "",
        "system_prompt": "review",
        "context": 2048,
        "max_tokens": 64,
        "engine": "llama",
    }))
    agents = build_swarm_config.load_agents(agents_dir)
    assert "agent_id" not in agents[0]


def test_load_agents_sorts_by_name(tmp_path):
    agents_dir = tmp_path / "agents"
    agents_dir.mkdir()
    for name in ["zeta", "alpha", "mango"]:
        (agents_dir / f"{name}.json").write_text(json.dumps({
            "name": name, "model": "", "system_prompt": "x",
            "context": 2048, "max_tokens": 64, "engine": "llama",
        }))
    agents = build_swarm_config.load_agents(agents_dir)
    assert [a["name"] for a in agents] == ["alpha", "mango", "zeta"]


# ---------------------------------------------------------------------------
# gpu_layers across the roster
# ---------------------------------------------------------------------------
# This replaces test_agents_do_not_pin_gpu_layers, which asserted that NO agent
# may set gpu_layers so that gpu_detect.h could decide per host. That rule was
# written for the failure it prevents — telling a CPU-only box to offload every
# layer to a GPU it does not have — but it is unsafe as a blanket rule on a
# discrete-VRAM host: gpu_detect.h sees /dev/nvidiactl and defaults EVERY llama
# group to 99, so on a 12 GB card the second fully-offloaded server OOMs the
# GPU. The Linux roster therefore pins all 13 deliberately (see
# MATRIX_DEFAULT_GPU_LAYERS in matrix-env.local.sh).
#
# So the invariant is not "never pin" or "always pin" — it is that the roster is
# INTERNALLY COHERENT and never asks a host for VRAM it has none of. The
# original concern survives as test_no_gpu_offload_on_a_cpu_only_host, which
# asserts it on the hosts where it is actually true.

def _agent_files() -> list[tuple[str, dict]]:
    return [(p.name, json.loads(p.read_text()))
            for p in sorted(AGENTS_DIR.glob("*.json"))]


def _llama_agents() -> list[tuple[str, dict]]:
    """Only llama agents — gpu_layers is a llama.cpp flag and means nothing to
    an MLX agent, which runs on unified memory with no layer split."""
    return [(n, d) for n, d in _agent_files() if d.get("engine") == "llama"]


def test_agent_gpu_layers_are_valid() -> None:
    """gpu_layers is an int in range wherever it appears.

    A string "99" survives JSON and reaches the spawn as --n-gpu-layers "99",
    which llama.cpp accepts, so a type slip here shows up as a memory surprise
    rather than a parse error.
    """
    bad = []
    for name, data in _agent_files():
        if "gpu_layers" not in data:
            continue
        value = data["gpu_layers"]
        if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 999:
            bad.append(f"{name}={value!r}")
    assert not bad, "gpu_layers must be an int in 0..999: " + ", ".join(bad)


def test_agent_gpu_layers_agree_within_a_server_group() -> None:
    """Agents sharing a server_group must ask for the same offload.

    A server_group is ONE llama-server process serving every agent in it, so
    two members disagreeing about gpu_layers is a contradiction the spawn
    resolves silently by whichever agent it reads first. The loser then runs at
    an offload nobody chose, and the VRAM projection for the group is wrong.
    """
    groups: dict[str, dict[str, int]] = {}
    for name, data in _llama_agents():
        group = data.get("server_group")
        if not group or "gpu_layers" not in data:
            continue
        groups.setdefault(group, {})[name] = data["gpu_layers"]

    conflicts = {g: members for g, members in groups.items()
                 if len(set(members.values())) > 1}
    assert not conflicts, (
        "server_group members disagree on gpu_layers (one process, one value): "
        + "; ".join(f"{g}: {m}" for g, m in conflicts.items()))


def test_agent_gpu_layers_are_declared_consistently() -> None:
    """All llama agents declare gpu_layers, or none do — never a mix.

    The mix is the dangerous state. Agents that omit it fall through to
    gpu_detect.h (99 on any host with a GPU node) while their neighbours use a
    hand-budgeted value, so the roster's real VRAM demand stops matching the
    number anyone reasoned about.
    """
    declared = [n for n, d in _llama_agents() if "gpu_layers" in d]
    absent = [n for n, d in _llama_agents() if "gpu_layers" not in d]
    assert not (declared and absent), (
        f"roster is half-pinned — declared: {declared}; absent (host-detected, "
        f"which is 99 wherever a GPU is present): {absent}")


@host_profile.requires_cpu_only
def test_no_gpu_offload_on_a_cpu_only_host() -> None:
    """The original rule, asserted on the host where it is actually true.

    With no GPU, a non-zero gpu_layers tells llama.cpp to offload to a device
    that is not there. Skipped on GPU hosts, where a non-zero value is the
    operator's VRAM budget and not this test's business.
    """
    offloading = [f"{n}={d['gpu_layers']}" for n, d in _llama_agents()
                  if d.get("gpu_layers", 0)]
    assert not offloading, (
        f"host has no GPU ({host_profile.describe()}) but agents ask for "
        f"offload: {', '.join(offloading)}. Set gpu_layers to 0 for this host, "
        "or leave MATRIX_DEFAULT_GPU_LAYERS=0 in matrix-env.local.sh.")


# ---------------------------------------------------------------------------
# One copy per agent: ccc_config/agents/ holds identity + stock placement;
# a profile holds placement-only files for the agents it places differently.
# ---------------------------------------------------------------------------

def _roster_repo(tmp_path: Path) -> Path:
    import shutil
    (tmp_path / "ccc_config").mkdir()
    shutil.copytree(AGENTS_DIR, tmp_path / "ccc_config" / "agents")
    (tmp_path / "ccc_config" / "rosters" / "p").mkdir(parents=True)
    return tmp_path


def test_every_shipped_profile_is_placement_only():
    from swarm_profiles import IDENTITY_FIELDS
    stock = {p.name for p in AGENTS_DIR.glob("*.json")}
    for f in (ROOT / "ccc_config" / "rosters").glob("*/*.json"):
        assert f.name in stock, f"{f} places an agent that is not in ccc_config/agents"
        restated = IDENTITY_FIELDS & json.loads(f.read_text()).keys()
        assert not restated, f"{f} restates {sorted(restated)}; identity lives only in ccc_config/agents"


def test_profile_without_a_file_uses_stock_and_file_replaces_placement(tmp_path):
    from swarm_profiles import roster_agents
    root = _roster_repo(tmp_path)
    stock = json.loads((AGENTS_DIR / "reasoner.json").read_text())
    (root / "ccc_config/rosters/p/reasoner.json").write_text(json.dumps(
        {"backend": "vllm", "model": "/m/x", "port": 8100}))
    agents = {a["name"]: a for _, a in roster_agents(root, "p")}
    assert agents["architect"] == json.loads((AGENTS_DIR / "architect.json").read_text())
    r = agents["reasoner"]
    assert r["system_prompt"] == stock["system_prompt"]            # identity kept
    assert (r["backend"], r["port"]) == ("vllm", 8100)           # placement replaced
    # ...as a whole: stock placement such as --device none must not leak through
    assert "extra_args" not in r and "gpu_layers" not in r


@pytest.mark.parametrize("bad, message", [
    ({"name": "x", "port": 1}, "identity fields"),
    ({"system_prompt": "other", "port": 1}, "identity fields"),
])
def test_profile_may_not_restate_identity(tmp_path, bad, message):
    from swarm_profiles import roster_agents
    root = _roster_repo(tmp_path)
    (root / "ccc_config/rosters/p/reasoner.json").write_text(json.dumps(bad))
    with pytest.raises(ValueError, match=message):
        roster_agents(root, "p")


def test_profile_may_not_invent_an_agent(tmp_path):
    from swarm_profiles import roster_agents
    root = _roster_repo(tmp_path)
    (root / "ccc_config/rosters/p/ghost.json").write_text(json.dumps({"port": 1}))
    with pytest.raises(ValueError, match="not in ccc_config/agents: ghost.json"):
        roster_agents(root, "p")
