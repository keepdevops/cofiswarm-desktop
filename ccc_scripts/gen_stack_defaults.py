#!/usr/bin/env python3
"""Write the C++ header and shell snippet from ccc_config/stack-defaults.json.

Python and Node read the JSON themselves. C++ and shell cannot, and
matrix-kill.sh has to run when Python is broken, so those two copies are
generated and checked in. --check fails when either copy drifts.
"""
from __future__ import annotations

import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "ccc_inf"))

from orchestration.stack_defaults import cpp_const, table  # noqa: E402

HEADER = REPO / "ccc_code" / "cpp" / "yyyyy" / "cpp_core" / "src" / "stack_defaults_gen.h"
SHELL = REPO / "ccc_scripts" / "stack-defaults.sh"


def _c_string(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _sh_quote(text: str) -> str:
    return "'" + text.replace("'", "'\\''") + "'"


def _alias(entry: dict) -> str:
    aliases = entry.get("aliases") or []
    return aliases[0] if aliases else ""


def render_header(data: dict) -> str:
    lines = [
        "#pragma once",
        "// Generated from ccc_config/stack-defaults.json by ccc_scripts/gen_stack_defaults.py.",
        "// Do not edit.",
        "namespace stack_defaults {",
        "",
    ]
    for entry in data["ports"]:
        const = cpp_const(entry["name"])
        lines.append(f"inline constexpr const char* kName{const[1:]} = {_c_string(entry['name'])};")
        lines.append(f"inline constexpr int {const} = {entry['default']};")
        lines.append(f"inline constexpr const char* kAlias{const[1:]} = {_c_string(_alias(entry))};")
    lines.append(f"inline constexpr int kDynamicPortBase = {data['dynamicPortBase']};")
    lines.append(f"inline constexpr const char* kPrefix = {_c_string(data['prefix'])};")
    lines.append(
        f"inline constexpr const char* kLlamaServerSuffix = {_c_string(data['llamaServer']['suffix'])};"
    )
    model = data["modelDir"]
    lines.append(f"inline constexpr const char* kModelDir = {_c_string(model['default'])};")
    lines.append("inline constexpr const char* kLegacyModelDirs[] = {")
    for root in model["legacy"]:
        lines.append(f"    {_c_string(root)},")
    lines.append("};")
    lines.append(
        "inline constexpr int kLegacyModelDirCount = "
        "sizeof(kLegacyModelDirs) / sizeof(kLegacyModelDirs[0]);"
    )
    slots = data["slotsDir"]
    lines.append(
        f"inline constexpr const char* kSlotsHomeRelative = {_c_string(slots['homeRelative'])};"
    )
    lines.append(f"inline constexpr const char* kSlotsFallback = {_c_string(slots['fallback'])};")
    lines.append(
        "inline constexpr const char* kMlxPrefixHomeRelative = "
        + _c_string(data["mlxPrefix"]["homeRelative"]) + ";"
    )
    lines.append("inline constexpr const char* kMlxSearchRoots[] = {")
    for root in data["mlxSearchRoots"]:
        lines.append(f"    {_c_string(root)},")
    lines.append("};")
    lines.append(
        "inline constexpr int kMlxSearchRootCount = "
        "sizeof(kMlxSearchRoots) / sizeof(kMlxSearchRoots[0]);"
    )
    lines.append("inline constexpr const char* kMlxEnvNames[] = {")
    for name in data["mlxEnvNames"]:
        lines.append(f"    {_c_string(name)},")
    lines.append("};")
    lines.append(
        "inline constexpr int kMlxEnvNameCount = sizeof(kMlxEnvNames) / sizeof(kMlxEnvNames[0]);"
    )
    lines.append(f"inline constexpr const char* kVllmEnvName = {_c_string(data['vllmEnvName'])};")
    lines.append(f"inline constexpr const char* kActiveConfig = {_c_string(data['activeConfig'])};")
    lines.append(f"inline constexpr const char* kOwnedLlama = {_c_string(data['ownedLlama'])};")
    lines.append(f"inline constexpr const char* kOwnedMarker = {_c_string(data['ownedMarker'])};")
    lines.append("")
    lines.append("}  // namespace stack_defaults")
    lines.append("")
    return "\n".join(lines)


def render_shell(data: dict) -> str:
    lines = [
        "# Generated from ccc_config/stack-defaults.json by ccc_scripts/gen_stack_defaults.py.",
        "# Do not edit. Sourced by stack-ports.sh, llama-bin.sh, model-dir.sh, and mlx-env.sh.",
        "if [ -n \"${_STACK_DEFAULTS_LOADED:-}\" ]; then",
        "  return 0",
        "fi",
        "_STACK_DEFAULTS_LOADED=1",
        "",
        "STACK_PORT_NAMES=(",
    ]
    for entry in data["ports"]:
        lines.append(f"  {entry['name']}")
    lines.append(")")
    for entry in data["ports"]:
        lines.append(f"{entry['name']}_DEFAULT={entry['default']}")
        alias = _alias(entry)
        if alias:
            lines.append(f"{entry['name']}_ALIAS={alias}")
    lines.append(f"DYNAMIC_PORT_BASE={data['dynamicPortBase']}")
    lines.append(f"PREFIX_DEFAULT={_sh_quote(data['prefix'])}")
    lines.append(f"LLAMA_SERVER_SUFFIX={_sh_quote(data['llamaServer']['suffix'])}")
    model = data["modelDir"]
    lines.append(f"MODEL_DIR_DEFAULT={_sh_quote(model['default'])}")
    lines.append("LEGACY_MODEL_DIRS=(")
    for root in model["legacy"]:
        lines.append(f"  {_sh_quote(root)}")
    lines.append(")")
    slots = data["slotsDir"]
    lines.append(f"SLOTS_HOME_RELATIVE={_sh_quote(slots['homeRelative'])}")
    lines.append(f"SLOTS_FALLBACK={_sh_quote(slots['fallback'])}")
    lines.append(f"MLX_PREFIX_HOME_RELATIVE={_sh_quote(data['mlxPrefix']['homeRelative'])}")
    lines.append("MLX_SEARCH_ROOTS=(")
    for root in data["mlxSearchRoots"]:
        lines.append(f"  {_sh_quote(root)}")
    lines.append(")")
    lines.append("MLX_ENV_NAMES=(")
    for name in data["mlxEnvNames"]:
        lines.append(f"  {_sh_quote(name)}")
    lines.append(")")
    lines.append(f"VLLM_ENV_NAME={_sh_quote(data['vllmEnvName'])}")
    lines.append(f"ACTIVE_CONFIG_DEFAULT={_sh_quote(data['activeConfig'])}")
    lines.append(f"OWNED_LLAMA_PATTERN={_sh_quote(data['ownedLlama'])}")
    lines.append(f"OWNED_MARKER_PATTERN={_sh_quote(data['ownedMarker'])}")
    lines.append("")
    return "\n".join(lines)


def _write(path: Path, text: str) -> bool:
    if path.is_file() and path.read_text(encoding="utf-8") == text:
        return False
    path.write_text(text, encoding="utf-8")
    return True


def main(argv: list[str]) -> int:
    data = table()
    header = render_header(data)
    shell = render_shell(data)
    if "--check" in argv:
        stale = []
        for path, text in ((HEADER, header), (SHELL, shell)):
            if not path.is_file() or path.read_text(encoding="utf-8") != text:
                stale.append(str(path.relative_to(REPO)))
        if stale:
            print(
                "stack defaults are stale: " + ", ".join(stale)
                + " — run python3 ccc_scripts/gen_stack_defaults.py",
                file=sys.stderr,
            )
            return 1
        return 0
    changed = []
    if _write(HEADER, header):
        changed.append(HEADER.name)
    if _write(SHELL, shell):
        changed.append(SHELL.name)
    if changed:
        print("wrote " + ", ".join(changed))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
