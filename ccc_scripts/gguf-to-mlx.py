#!/usr/bin/env python3
"""gguf-to-mlx.py — turn a local GGUF into an MLX safetensors model directory.

The weights are converted on this machine: the gguf package (llama.cpp's own
reference dequantizer) expands the GGUF, gguf_mlx_map.py renames the tensors (and undoes llama.cpp's Q/K
permutation), and mlx_lm quantizes and writes model.safetensors. Only the
original repo's config.json and tokenizer files are fetched (a few MB),
because a GGUF does not carry a tokenizer.json, and they are checked against
the GGUF's own shapes before anything is written.

Quality: a Q4_K_M GGUF is already quantized, so this quantizes twice. Where
mlx-community publishes the model, mlx-models.sh gets a better copy.

Usage:
  python ccc_scripts/gguf-to-mlx.py MODEL.gguf [--hf-repo OWNER/REPO]
         [--q-bits 4|8|16] [--q-group-size 64] [--dest DIR] [--name NAME]

Writes $MATRIX_MODEL_DIR/MLX/MLX/<name>/, where the proxy scan finds MLX models.
Run it from the vllm-env (mlx, mlx_lm, huggingface_hub, gguf), or in dist/ as
  python/.venv/bin/python scripts/gguf-to-mlx.py MODEL.gguf
(install.sh puts gguf in that venv). Apple Silicon only.

Not mx.load(): mlx 0.32's GGUF reader dequantizes Q4_K wrongly (0.90
correlation with llama.cpp's own output; Q6_K is exact), and Q4_K_M is mostly
Q4_K, so the model it yields produces garbage.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gguf_mlx_map import ConvertError, check_config, default_repo, map_weights  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TOKENIZER_FILES = ["config.json", "generation_config.json", "tokenizer.json",
                   "tokenizer_config.json", "special_tokens_map.json", "tokenizer.model"]
# The proxy's MLX pre-flight (proxy_validate.cpp) needs these plus weights.
REQUIRED = ["config.json", "tokenizer.json", "tokenizer_config.json"]


def log(msg: str) -> None:
    print(f"[gguf-to-mlx] {msg}", file=sys.stderr, flush=True)


def default_dest() -> Path:
    env = os.environ.get("MATRIX_MODEL_DIR")
    if env:
        return Path(env) / "MLX" / "MLX"
    # A source checkout keeps it in DATA/config; dist/ ships it as config/.
    for path in (ROOT / "DATA/config/stack-defaults.json", ROOT / "config/stack-defaults.json"):
        if path.is_file():
            defaults = json.loads(path.read_text())
            return Path(defaults["modelDir"]["default"]) / "MLX" / "MLX"
    raise ConvertError(f"no stack-defaults.json under {ROOT}; set MATRIX_MODEL_DIR or pass --dest")


def parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("gguf", type=Path)
    p.add_argument("--hf-repo", help="repo with the original config.json + tokenizer "
                   "(default: derived from the GGUF metadata, llama/qwen2 only)")
    p.add_argument("--q-bits", type=int, choices=(4, 8, 16), default=4,
                   help="16 writes float16 unquantized (default 4)")
    p.add_argument("--q-group-size", type=int, choices=(32, 64, 128), default=64)
    p.add_argument("--dest", type=Path, help="destination root (default $MATRIX_MODEL_DIR/MLX/MLX)")
    p.add_argument("--name", help="output directory name (default <gguf stem>-mlx-<bits>bit)")
    return p.parse_args(argv)


def open_gguf(path: Path):
    """(reader, metadata as Python values); the tensors stay memory-mapped."""
    try:
        import gguf
        from gguf.quants import dequantize
    except ImportError as exc:
        log(f"ERROR: {exc}")
        raise ConvertError("the gguf package is missing: pip install gguf (in vllm-env)") from exc
    del dequantize  # imported here only to fail early when gguf is too old
    reader = gguf.GGUFReader(str(path))
    meta = {}
    for name, field in reader.fields.items():
        if name.startswith("GGUF.") or name.startswith("tokenizer.ggml.") and name not in (
                "tokenizer.ggml.model", "tokenizer.ggml.pre"):
            continue
        meta[name] = field.contents()
    return reader, meta


def dequantize_all(reader) -> dict:
    """Every tensor as a float16 mx array under its GGUF name."""
    import mlx.core as mx
    import numpy as np
    from gguf.quants import dequantize

    weights = {}
    for t in reader.tensors:
        shape = tuple(int(d) for d in reversed(t.shape))
        arr = dequantize(t.data, t.tensor_type).reshape(shape)
        weights[t.name] = mx.array(arr.astype(np.float16))
    return weights


def fetch_tokenizer(repo: str, into: Path) -> Path:
    from huggingface_hub import snapshot_download
    log(f"fetching config + tokenizer from {repo} (no weights)")
    try:
        snapshot_download(repo_id=repo, local_dir=str(into), allow_patterns=TOKENIZER_FILES)
    except Exception as exc:
        log(f"ERROR: fetching {repo} failed: {exc}")
        raise ConvertError(f"could not fetch {repo}; pass --hf-repo with an ungated repo") from exc
    shutil.rmtree(into / ".cache", ignore_errors=True)
    missing = [f for f in ("config.json", "tokenizer_config.json") if not (into / f).exists()]
    if missing:
        raise ConvertError(f"{repo} has no {', '.join(missing)}")
    return into


def build_model(mapped: dict, config: dict, bits: int, group: int):
    import mlx.core as mx
    from mlx.utils import tree_flatten
    from mlx_lm.utils import _get_classes, quantize_model

    model_class, args_class = _get_classes(config)
    model = model_class(args_class.from_dict(config))
    weights = {k: v.astype(mx.float16) for k, v in mapped.items()}
    if hasattr(model, "sanitize"):
        weights = model.sanitize(weights)
    model.load_weights(list(weights.items()), strict=True)
    mx.eval(model.parameters())
    if bits != 16:
        model, config = quantize_model(model, config, group, bits)
    log(f"model built: {sum(v.size for _, v in tree_flatten(model.parameters())):,} parameters")
    return model, config


def convert(args) -> Path:
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise ConvertError(f"MLX needs Apple Silicon (this host is {platform.system()} {platform.machine()})")
    src = args.gguf.expanduser().resolve()
    if src.suffix.lower() != ".gguf" or not src.is_file():
        raise ConvertError(f"not a .gguf file: {src}")
    dest_root = (args.dest or default_dest()).expanduser()
    name = args.name or f"{src.stem}-mlx-{args.q_bits}bit"
    dest = dest_root / name
    if dest.exists():
        raise ConvertError(f"{dest} already exists; delete it or pass --name")
    dest_root.mkdir(parents=True, exist_ok=True)
    need = int(src.stat().st_size * (1.2 if args.q_bits == 4 else 4.5)) + (1 << 30)
    free = shutil.disk_usage(dest_root).free
    if free < need:
        raise ConvertError(f"{dest_root} has {free >> 30} GiB free; this needs about {need >> 30} GiB")
    # Measured: Qwen2.5-Coder-7B Q4_K_M (4.4 GiB) peaked at 20.4 GiB resident,
    # since every tensor is held as float16 before quantizing.
    ram = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    peak = int(src.stat().st_size * 5)
    if peak > ram * 0.9:
        raise ConvertError(f"needs about {peak >> 30} GiB of memory and this machine has {ram >> 30} GiB; "
                           "get the model from mlx-community instead (mlx-models.sh --model REPO)")

    from mlx_lm.tokenizer_utils import load as load_tokenizer
    from mlx_lm.utils import save

    reader, meta = open_gguf(src)
    repo = args.hf_repo or default_repo(meta)

    partial = dest_root / f"{name}.partial"
    shutil.rmtree(partial, ignore_errors=True)
    try:
        tok_dir = fetch_tokenizer(repo, partial.with_name(f"{name}.tokenizer"))
        config = json.loads((tok_dir / "config.json").read_text())
        log(f"dequantizing {src.name} ({src.stat().st_size >> 20} MiB) in memory")
        mapped = map_weights(dequantize_all(reader), meta)
        check_config(config, meta, mapped)
        model, config = build_model(mapped, config, args.q_bits, args.q_group_size)
        tokenizer = load_tokenizer(tok_dir)
        log(f"writing {partial}")
        save(partial, tok_dir, model, tokenizer, config)
        missing = [f for f in REQUIRED if not (partial / f).exists()]
        if missing or not list(partial.glob("model*.safetensors")):
            raise ConvertError(f"output is missing {missing or 'model.safetensors'}; the proxy would reject it")
        partial.rename(dest)
    except Exception:
        log(f"ERROR: conversion failed; removing {partial}")
        shutil.rmtree(partial, ignore_errors=True)
        raise
    finally:
        shutil.rmtree(partial.with_name(f"{name}.tokenizer"), ignore_errors=True)
    return dest


def main(argv=None) -> int:
    args = parse_args(argv)
    try:
        dest = convert(args)
    except ConvertError as exc:
        log(f"ERROR: {exc}")
        return 2
    size = sum(f.stat().st_size for f in dest.rglob("*") if f.is_file())
    log(f"OK  {dest} ({size >> 20} MiB)")
    log(f'Point an agent at it with "model": "{dest}" and "backend": "mlx".')
    return 0


if __name__ == "__main__":
    sys.exit(main())
