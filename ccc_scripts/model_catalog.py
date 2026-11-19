#!/usr/bin/env python3
"""model_catalog.py — read DATA/config/model-catalog.json for the download scripts.

The catalogue is what CAN be downloaded; what is on disk is the proxy's scan
(GET /api/models). models_hf.sh and vllm-models.sh used to hardcode their own
tables. They, and mlx-models.sh, now ask this module, so one file is the single
source.

Stdlib only: models_hf.sh runs before any conda env exists, so pydantic is not
available. The schema is checked field by field below, and any violation is a
hard error naming the entry, never a skipped row.

    model_catalog.py list   [--backend llama|vllm|mlx]
    model_catalog.py select --backend B [--model ID]... [--skip ID]... [--all] [--tag T]

`select` prints one tab-separated line per entry for the shell to read:
    llama:      id  repo  remote_file  file  dir
    vllm, mlx:  id  repo  dir
With no --model it selects the entries marked "default": true (or every entry
with --all, or every entry tagged T with --tag T), minus --skip. An unknown id
in --model or --skip, or a tag no entry carries, exits 2.
"""
import argparse
import json
import os
import sys
from pathlib import Path

SCHEMA_VERSION = 1
BACKENDS = ("llama", "vllm", "mlx")
# mlx lives where the proxy scan finds MLX model directories (proxy_models_scan.cpp).
DIRS = {"llama": ("small", "medium", "large", "embed"), "vllm": ("vllm",), "mlx": ("MLX/MLX",)}
BASES = ("resident", "added")

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "DATA/config" / "model-catalog.json"

# field -> (type, required). remote_file/file are required for llama only.
FIELDS = {
    "id": (str, True), "backend": (str, True), "dir": (str, True),
    "repo": (str, True), "quant": (str, True), "size_gb": ((int, float), True),
    "default": (bool, True), "tags": (list, True), "vram": (list, True),
    "remote_file": (str, False), "file": (str, False), "note": (str, False),
}
VRAM_FIELDS = {
    "mib": (int, True), "basis": (str, True), "card": (str, True),
    "source": (str, True), "ctx": (int, False),
}


class CatalogError(ValueError):
    """The catalogue file is missing, unreadable or violates the schema."""


def _check_fields(obj, spec, where):
    if not isinstance(obj, dict):
        raise CatalogError(f"{where}: expected an object, got {type(obj).__name__}")
    unknown = set(obj) - set(spec)
    if unknown:
        raise CatalogError(f"{where}: unknown field(s) {sorted(unknown)}")
    for name, (typ, required) in spec.items():
        if name not in obj:
            if required:
                raise CatalogError(f"{where}: missing required field '{name}'")
            continue
        val = obj[name]
        # bool is an int subclass; a true/false where a number belongs is a typo.
        if isinstance(val, bool) and typ is not bool:
            raise CatalogError(f"{where}: '{name}' must not be a boolean")
        if not isinstance(val, typ):
            raise CatalogError(f"{where}: '{name}' has the wrong type ({type(val).__name__})")
        if isinstance(val, str) and not val.strip():
            raise CatalogError(f"{where}: '{name}' is empty")


def _check_entry(m, i):
    where = f"models[{i}]"
    _check_fields(m, FIELDS, where)
    where = f"models[{i}] ({m['id']})"
    if m["backend"] not in BACKENDS:
        raise CatalogError(f"{where}: backend '{m['backend']}' is not one of {BACKENDS}")
    if m["dir"] not in DIRS[m["backend"]]:
        raise CatalogError(f"{where}: dir '{m['dir']}' is not valid for {m['backend']}: {DIRS[m['backend']]}")
    if "/" not in m["repo"] or m["repo"].count("/") != 1:
        raise CatalogError(f"{where}: repo '{m['repo']}' is not <owner>/<name>")
    if m["size_gb"] <= 0:
        raise CatalogError(f"{where}: size_gb must be positive")
    if m["backend"] == "llama":
        for f in ("remote_file", "file"):
            if f not in m:
                raise CatalogError(f"{where}: llama entries need '{f}'")
            if "/" in m[f] or not m[f].endswith(".gguf"):
                raise CatalogError(f"{where}: '{f}' must be a bare .gguf filename")
    elif "remote_file" in m or "file" in m:
        raise CatalogError(f"{where}: {m['backend']} entries are whole repos; drop remote_file/file")
    if not all(isinstance(t, str) and t for t in m["tags"]):
        raise CatalogError(f"{where}: tags must be non-empty strings")
    for j, v in enumerate(m["vram"]):
        _check_fields(v, VRAM_FIELDS, f"{where}.vram[{j}]")
        if v["basis"] not in BASES:
            raise CatalogError(f"{where}.vram[{j}]: basis '{v['basis']}' is not one of {BASES}")
        if v["mib"] <= 0:
            raise CatalogError(f"{where}.vram[{j}]: mib must be positive")


def validate(doc):
    """Return the model list from a parsed catalogue, or raise CatalogError."""
    if not isinstance(doc, dict):
        raise CatalogError("catalogue root must be an object")
    if doc.get("schema_version") != SCHEMA_VERSION:
        raise CatalogError(f"schema_version must be {SCHEMA_VERSION}, got {doc.get('schema_version')!r}")
    models = doc.get("models")
    if not isinstance(models, list) or not models:
        raise CatalogError("'models' must be a non-empty list")
    seen_ids, seen_files = set(), set()
    for i, m in enumerate(models):
        _check_entry(m, i)
        if m["id"] in seen_ids:
            raise CatalogError(f"duplicate id '{m['id']}'")
        seen_ids.add(m["id"])
        # Two entries writing the same local file would make one silently "present".
        target = (m["dir"], m.get("file") or m["repo"].split("/")[1])
        if target in seen_files:
            raise CatalogError(f"{m['id']}: another entry already writes {target[0]}/{target[1]}")
        seen_files.add(target)
    return models


def load(path=None):
    path = Path(path or os.environ.get("MATRIX_MODEL_CATALOG") or DEFAULT_PATH)
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise CatalogError(f"cannot read {path}: {e}") from e
    return validate(doc)


def select(models, backend, wanted=(), skip=(), include_all=False, tag=None):
    """Entries for one backend: the named ones, else defaults (or all, or one
    tag's set — a tag is an explicit choice, so it ignores "default"), minus skip."""
    pool = [m for m in models if m["backend"] == backend]
    if tag is not None:
        tagged = [m for m in pool if tag in m["tags"]]
        if not tagged:
            known = sorted({t for m in pool for t in m["tags"]})
            raise CatalogError(f"no {backend} entry is tagged {tag!r} (tags: {', '.join(known)})")
    ids = {m["id"] for m in pool}
    unknown = [x for x in (*wanted, *skip) if x not in ids]
    if unknown:
        raise CatalogError(f"unknown {backend} model id(s): {', '.join(unknown)} "
                           f"(known: {', '.join(sorted(ids))})")
    if wanted:
        chosen = [m for m in pool if m["id"] in wanted]
    elif tag is not None:
        chosen = tagged
    else:
        chosen = [m for m in pool if include_all or m["default"]]
    return [m for m in chosen if m["id"] not in skip]


def _row(m):
    if m["backend"] == "llama":
        return "\t".join((m["id"], m["repo"], m["remote_file"], m["file"], m["dir"]))
    return "\t".join((m["id"], m["repo"], m["dir"]))


def _print_list(models, backend):
    rows = [m for m in models if backend in (None, m["backend"])]
    print(f"{'ID':<22} {'BACKEND':<7} {'DIR':<7} {'QUANT':<7} {'GB':>6}  {'VRAM':<12} DEFAULT  REPO")
    for m in rows:
        v = m["vram"][0] if m["vram"] else None
        vram = f"{'+' if v['basis'] == 'added' else ''}{v['mib']} MiB" if v else "-"
        print(f"{m['id']:<22} {m['backend']:<7} {m['dir']:<7} {m['quant']:<7} {m['size_gb']:>6.2f}  "
              f"{vram:<12} {'yes' if m['default'] else 'no':<7}  {m['repo']}")


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--catalog", help="catalogue path (default: $MATRIX_MODEL_CATALOG or DATA/config/model-catalog.json)")
    sub = p.add_subparsers(dest="cmd", required=True)
    pl = sub.add_parser("list")
    pl.add_argument("--backend", choices=BACKENDS)
    ps = sub.add_parser("select")
    ps.add_argument("--backend", choices=BACKENDS, required=True)
    ps.add_argument("--model", action="append", default=[])
    ps.add_argument("--skip", action="append", default=[])
    ps.add_argument("--all", action="store_true")
    ps.add_argument("--tag", default=None, help="every entry carrying this tag")
    args = p.parse_args(argv)
    try:
        models = load(args.catalog)
        if args.cmd == "list":
            _print_list(models, args.backend)
        else:
            for m in select(models, args.backend, args.model, args.skip, args.all, args.tag):
                print(_row(m))
    except CatalogError as e:
        print(f"[model_catalog] ERROR: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
