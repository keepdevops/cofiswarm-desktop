"""ccc_config/model-catalog.json and the model_catalog.py reader.

The download scripts take every entry this module hands them, so a malformed
row must fail loudly here rather than become a curl of a bad URL later.
"""
import copy
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ccc_scripts"))
import model_catalog as mc  # noqa: E402

SCRIPT = ROOT / "ccc_scripts" / "model_catalog.py"


@pytest.fixture
def doc():
    return json.loads(mc.DEFAULT_PATH.read_text())


def test_shipped_catalogue_is_valid():
    models = mc.load()
    assert {m["backend"] for m in models} == {"llama", "vllm"}


def test_every_roster_gguf_is_in_the_catalogue():
    """A roster naming a file the scripts cannot fetch is a launch that can only fail."""
    files = {m["file"] for m in mc.load() if m["backend"] == "llama"}
    missing = set()
    for cfg in (ROOT / "ccc_config").glob("rosters/*/*.json"):
        model = json.loads(cfg.read_text()).get("model", "")
        if model.endswith(".gguf") and Path(model).name not in files:
            missing.add(f"{cfg.parent.name}/{cfg.name}: {Path(model).name}")
    assert not missing, sorted(missing)


def test_vllm_has_exactly_one_default():
    defaults = [m for m in mc.load() if m["backend"] == "vllm" and m["default"]]
    assert [m["id"] for m in defaults] == ["coder7b"]


@pytest.mark.parametrize("mutate, message", [
    (lambda d: d.update(schema_version=2), "schema_version"),
    (lambda d: d["models"][0].update(backend="llamacpp"), "backend"),
    (lambda d: d["models"][0].update(dir="huge"), "dir"),
    (lambda d: d["models"][0].update(repo="no-slash"), "repo"),
    (lambda d: d["models"][0].update(size_gb=True), "boolean"),
    (lambda d: d["models"][0].update(size_gb=0), "positive"),
    (lambda d: d["models"][0].pop("file"), "file"),
    (lambda d: d["models"][0].update(file="sub/x.gguf"), "bare .gguf"),
    (lambda d: d["models"][0].update(typo=1), "unknown field"),
    (lambda d: d["models"][0]["vram"][0].update(basis="peak"), "basis"),
    (lambda d: d["models"][0]["vram"][0].pop("card"), "card"),
    (lambda d: d["models"].append(copy.deepcopy(d["models"][0])), "duplicate id"),
    (lambda d: d["models"][-1].update(file="x.gguf"), "drop remote_file"),
])
def test_schema_violations_are_rejected(doc, mutate, message):
    mutate(doc)
    with pytest.raises(mc.CatalogError, match=message):
        mc.validate(doc)


def test_two_entries_writing_one_file_are_rejected(doc):
    clone = copy.deepcopy(doc["models"][1])
    clone["id"] = "renamed"
    doc["models"].append(clone)
    with pytest.raises(mc.CatalogError, match="already writes"):
        mc.validate(doc)


def test_select_defaults_named_skip_and_unknown():
    models = mc.load()
    vllm_default = [m["id"] for m in mc.select(models, "vllm")]
    assert vllm_default == ["coder7b"]
    assert len(mc.select(models, "vllm", include_all=True)) == 4
    assert [m["id"] for m in mc.select(models, "llama", wanted=["phi4-mini"])] == ["phi4-mini"]
    ids = [m["id"] for m in mc.select(models, "llama", skip=["qwen2.5-14b"])]
    assert "qwen2.5-14b" not in ids and "phi4-mini" in ids
    with pytest.raises(mc.CatalogError, match="unknown llama model id"):
        mc.select(models, "llama", wanted=["coder7b"])  # a vllm id is not a llama id


def test_cli_select_rows_and_error_exit():
    out = subprocess.run([sys.executable, "-I", SCRIPT, "select", "--backend", "llama",
                          "--model", "phi4-mini"], capture_output=True, text=True, check=True)
    assert out.stdout.strip().split("\t") == [
        "phi4-mini", "bartowski/microsoft_Phi-4-mini-instruct-GGUF",
        "microsoft_Phi-4-mini-instruct-Q4_K_M.gguf", "Phi-4-mini-instruct-Q4_K_M.gguf", "small"]
    bad = subprocess.run([sys.executable, "-I", SCRIPT, "select", "--backend", "vllm",
                          "--model", "nope"], capture_output=True, text=True)
    assert bad.returncode == 2 and "unknown vllm model id" in bad.stderr


def test_cli_rejects_a_broken_catalogue(tmp_path):
    broken = tmp_path / "c.json"
    broken.write_text("{not json")
    out = subprocess.run([sys.executable, "-I", SCRIPT, "--catalog", broken, "list"],
                         capture_output=True, text=True)
    assert out.returncode == 2 and "cannot read" in out.stderr


def test_tag_selects_its_set_regardless_of_default():
    models = mc.load()
    m3 = mc.select(models, "llama", tag="m3-36gb")
    assert {m["id"] for m in m3} >= {"qwen2.5-14b", "phi3-mini", "gemma2-2b"}
    assert any(not m["default"] for m in m3)  # a tag is an explicit choice
    assert all("m3-36gb" in m["tags"] for m in m3)
    skipped = mc.select(models, "llama", tag="m3-36gb", skip=["gemma2-9b"])
    assert "gemma2-9b" not in {m["id"] for m in skipped}
    with pytest.raises(mc.CatalogError, match="no llama entry is tagged 'nope'"):
        mc.select(models, "llama", tag="nope")


def test_m3_set_matches_the_36gb_wrapper():
    """curl-model-download-36GB.sh is `models_hf.sh --tag m3-36gb`; keep both honest."""
    text = (ROOT / "ccc_scripts" / "curl-model-download-36GB.sh").read_text()
    assert "--tag m3-36gb" in text
    assert sum(m["size_gb"] for m in mc.select(mc.load(), "llama", tag="m3-36gb")) < 40
