#!/usr/bin/env python3
"""Enforce the three-layer boundaries (.claude/skills/*-layer/SKILL.md).

    presentation  UI/            HTTP only, through UI/src/api/client.js
    compute       COMPUTE/      no file I/O, no store paths, no UI
    data          DATA/         imports nothing from the other layers

Bundled headers (json.hpp, httplib.h) live in third_party/, outside every
layer, and are not scanned.

Tests are local-only and live in TESTS/ (gitignored). Any test file that git
tracks or has staged, wherever it is, is a violation (`tests-in-git`).

UI's import and fetch rules are enforced by oxlint (.oxlintrc.json); this
script re-checks the cross-layer imports and owns the compute and data rules.
Exit 0 when clean, 1 with one `file:line: rule: detail` per violation.
Run: python3 ccc_scripts/check_layers.py   (also part of `npm run lint`).

EXEMPT lists the reads that match a banned call but are not persistence, each
with its reason. Add to it only with a reason; everything else goes through a
DATA repository.
"""
from __future__ import annotations

import ast
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]

# path (repo-relative) -> why the file may touch the filesystem directly
EXEMPT = {
    "COMPUTE/orchestration/memory_utils.py": "host probe: /proc/meminfo",
    "COMPUTE/cpp/yyyyy/cpp_core/src/host_memory.cpp": "host probe: /proc/meminfo",
    "COMPUTE/cpp/yyyyy/cpp_core/src/gguf_kv_shape.cpp": "read-only GGUF model header",
    "COMPUTE/cpp/yyyyy/cpp_core/src/proxy_validate_gguf.cpp": "read-only GGUF model header",
    "COMPUTE/cpp/yyyyy/cpp_core/src/proxy_validate_gguf_impl.h": "read-only GGUF model header",
    "COMPUTE/cpp/yyyyy/cpp_core/src/proxy_validate.cpp": "read-only model config.json",
    "COMPUTE/cpp/yyyyy/cpp_core/src/proxy_validate_vllm.cpp": "read-only model config.json",
    "COMPUTE/cpp/yyyyy/cpp_core/src/proxy_configure_spawn_detach.h": "/dev/null for a detached child",
}

STORE_NAMES = {"sessions.json", "history.json", "swarm-config.json", "agent_logs", "presets"}
PY_BANNED_CALLS = {"open", "json.load", "json.dump", "shutil.copy", "shutil.copy2",
                   "shutil.copyfile", "shutil.move"}
PY_BANNED_METHODS = {"read_text", "write_text", "read_bytes", "write_bytes"}
CPP_BANNED = re.compile(r"\bstd::(?:ifstream|ofstream|fstream)\b|\bfopen\s*\(|"
                        r"(?<![\w.])(?:::)?open\s*\(\s*\"|std::filesystem::remove|\bfs::remove")
# Path forms only: the bare word "presets" is also a JSON key in swarm-config.json.
CPP_STORE = re.compile(r"\"/?(?:sessions\.json|history\.json|swarm-config\.json|agent_logs/?|presets/)\"|\"/presets\"")
OTHER_LAYER_PY = re.compile(r"^(?:UI|COMPUTE|orchestration|backends)\b")
DATA_CPP_INCLUDE = re.compile(r"#\s*include\s*\"(?!json\.hpp\"|cari_store/)([^\"]+)\"")
TEST_PATH = re.compile(r"^TESTS/|(^|/)conftest\.py$|(^|/)setupTests\.js$|(^|/)__tests__/|"
                       r"\.(test|spec)\.(js|jsx|mjs|ts|tsx)$|(^|/)test_[a-z][^/]*$|_test(\.py|\.cpp)?$")
UI_CROSS = re.compile(r"""(?:from|import|require\()\s*['"][^'"]*\b(COMPUTE|DATA)/""")


def tracked(*dirs: str) -> list[Path]:
    """Tracked plus new (untracked, not ignored) files: local-only tests stay out."""
    out = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", *dirs],
                         cwd=REPO, capture_output=True, text=True, check=True).stdout
    return [REPO / line for line in out.splitlines() if (REPO / line).is_file()]


def dotted(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{dotted(node.value)}.{node.attr}"
    return ""


def docstring_nodes(tree: ast.AST) -> set[int]:
    ids = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant):
                ids.add(id(body[0].value))
    return ids


def check_compute_py(path: Path, rel: str, out: list[str]) -> None:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=rel)
    except SyntaxError as exc:
        out.append(f"{rel}:{exc.lineno}: parse: {exc.msg}")
        return
    docs = docstring_nodes(tree)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            mod = node.module if isinstance(node, ast.ImportFrom) else node.names[0].name
            if mod and mod.startswith("UI"):
                out.append(f"{rel}:{node.lineno}: compute-imports-ui: {mod}")
        elif isinstance(node, ast.Call) and rel not in EXEMPT:
            name = dotted(node.func)
            if name in PY_BANNED_CALLS:
                out.append(f"{rel}:{node.lineno}: compute-file-io: {name}() - use a DATA repository")
            elif isinstance(node.func, ast.Attribute) and node.func.attr in PY_BANNED_METHODS:
                out.append(f"{rel}:{node.lineno}: compute-file-io: .{node.func.attr}() - use a DATA repository")
        elif (isinstance(node, ast.Constant) and isinstance(node.value, str)
              and id(node) not in docs and node.value.strip("/") in STORE_NAMES):
            out.append(f"{rel}:{node.lineno}: compute-store-path: {node.value!r} - the repository owns it")


def check_compute_cpp(path: Path, rel: str, out: list[str]) -> None:
    if rel in EXEMPT:
        return
    for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        code = line.split("//", 1)[0]
        if CPP_BANNED.search(code):
            out.append(f"{rel}:{n}: compute-file-io: {code.strip()[:80]} - use a DATA/cpp repository")
        if CPP_STORE.search(code) and "svr." not in code:
            out.append(f"{rel}:{n}: compute-store-path: {code.strip()[:80]}")
        if "UI" in code and "#include" in code:
            out.append(f"{rel}:{n}: compute-imports-ui: {code.strip()}")


def check_data(path: Path, rel: str, out: list[str]) -> None:
    text = path.read_text(encoding="utf-8", errors="replace")
    if path.suffix == ".py":
        for node in ast.walk(ast.parse(text, filename=rel)):
            mod = (node.module if isinstance(node, ast.ImportFrom)
                   else node.names[0].name if isinstance(node, ast.Import) else None)
            if mod and OTHER_LAYER_PY.match(mod):
                out.append(f"{rel}:{node.lineno}: data-imports-layer: {mod}")
    elif path.suffix in {".h", ".hpp", ".cpp"}:
        for n, line in enumerate(text.splitlines(), 1):
            m = DATA_CPP_INCLUDE.search(line)
            if m:
                out.append(f"{rel}:{n}: data-imports-layer: #include \"{m.group(1)}\"")


def check_ui(path: Path, rel: str, out: list[str]) -> None:
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        m = UI_CROSS.search(line)
        if m:
            out.append(f"{rel}:{n}: ui-imports-layer: {m.group(1)}")
        if "/api/mlx" in line:
            out.append(f"{rel}:{n}: ui-mlx-route: /api/mlx is not a UI route")


def check_tests_untracked(out: list[str]) -> None:
    """Tests never reach git: not in the index, not staged (TESTS/README.md)."""
    for args in (["ls-files"], ["diff", "--cached", "--name-only", "--diff-filter=ACMR"]):
        names = subprocess.run(["git", *args], cwd=REPO, capture_output=True,
                               text=True, check=True).stdout.splitlines()
        for name in names:
            if TEST_PATH.search(name):
                out.append(f"{name}:1: tests-in-git: tests are local-only; "
                           f"git rm --cached {name} and keep it in TESTS/")


def main() -> int:
    out: list[str] = []
    check_tests_untracked(out)
    for path in tracked("COMPUTE"):
        rel = path.relative_to(REPO).as_posix()
        if "/build" in rel or "/_distbuild" in rel:
            continue
        if path.suffix == ".py":
            check_compute_py(path, rel, out)
        elif path.suffix in {".cpp", ".h", ".hpp", ".cc"}:
            check_compute_cpp(path, rel, out)
    for path in tracked("DATA"):
        check_data(path, path.relative_to(REPO).as_posix(), out)
    for path in tracked("UI/src"):
        if path.suffix in {".js", ".jsx"}:
            check_ui(path, path.relative_to(REPO).as_posix(), out)
    for line in out:
        print(line)
    if out:
        print(f"check_layers: {len(out)} violation(s)", file=sys.stderr)
        return 1
    print("check_layers: presentation, compute and data layers are separated; no tests in git")
    return 0


if __name__ == "__main__":
    sys.exit(main())
