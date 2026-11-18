"""C/C++ components of the payload that no package-manager cataloger can see.

  * dylibs bundled into dist/bin/lib  -> Homebrew keg version (Cellar lookup)
  * headers vendored into cpp_core/src -> version macros in the header itself
  * llama-server                       -> its own `--version` build number

Bundling rewrites install names and re-signs, so a dylib never hashes the same
as its keg; it is matched by file name, which must resolve to exactly one keg.
Anything ambiguous, unknown or unbundled is an error, not a skipped component.
"""
import glob
import json
import os
import re
import subprocess

from cdx import component, die, log

CELLAR = "/opt/homebrew/Cellar"

# formula -> (NVD vendor, NVD product). A new bundled formula must be added
# here, or the inventory fails rather than ship an unscanned library.
FORMULA_CPE = {
    "openssl@3": ("openssl", "openssl"),
    "openssl@4": ("openssl", "openssl"),
    "libpq": ("postgresql", "postgresql"),
    "krb5": ("mit", "kerberos_5"),
    "prometheus-cpp": ("jupp0r", "prometheus-cpp"),
}

VENDORED = {
    # file: (name, NVD vendor, NVD product, purl namespace)
    "httplib.h": ("cpp-httplib", "yhirose", "cpp-httplib", "yhirose"),
    "json.hpp": ("nlohmann-json", "json-for-modern-cpp_project", "json-for-modern-cpp", "nlohmann"),
}

SYSTEM_PREFIXES = ("/usr/lib/", "/System/Library/")


def cpe(vendor, product, version):
    return f"cpe:2.3:a:{vendor}:{product}:{version}:*:*:*:*:*:*:*"


def run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError) as exc:
        die(f"{' '.join(cmd)} failed: {exc}")


def keg_for(dylib):
    hits = {tuple(p.split("/")[4:6])
            for p in glob.glob(f"{CELLAR}/*/*/lib/{dylib}")}
    if len(hits) != 1:
        die(f"{dylib}: expected exactly one Homebrew keg, found {sorted(hits) or 'none'}"
            " - rebuild dist/ against a single installed version")
    formula, version = hits.pop()
    return formula, re.sub(r"_\d+$", "", version)  # drop Homebrew revision suffix


def check_linkage(dist):
    """Every non-system library the binaries load must be bundled in dist/bin/lib."""
    lib_dir = os.path.join(dist, "bin", "lib")
    bundled = {os.path.basename(p) for p in glob.glob(os.path.join(lib_dir, "*.dylib"))}
    objects = [p for p in glob.glob(os.path.join(dist, "bin", "*"))
               if os.path.isfile(p) and os.access(p, os.X_OK)]
    objects += glob.glob(os.path.join(lib_dir, "*.dylib"))
    if not objects:
        die(f"no binaries under {dist}/bin - run ccc_scripts/build-dist.sh")
    for obj in objects:
        for line in run(["otool", "-L", obj]).splitlines()[1:]:
            dep = line.strip().split(" ")[0]
            if dep.startswith(SYSTEM_PREFIXES):
                continue
            if dep.startswith(("@rpath/", "@loader_path/", "@executable_path/")):
                if os.path.basename(dep) not in bundled:
                    die(f"{obj} links {dep}, which is not bundled in {lib_dir}")
                continue
            die(f"{obj} links {dep} outside dist/ - it would not ship, fix bundling")
    log(f"linkage: {len(objects)} binaries/dylibs reference only system or bundled libs")
    return sorted(bundled)


def bundled_libs(dist):
    by_formula = {}
    for dylib in check_linkage(dist):
        formula, version = keg_for(dylib)
        by_formula.setdefault((formula, version), []).append(dylib)
    comps = []
    for (formula, version), dylibs in sorted(by_formula.items()):
        if formula not in FORMULA_CPE:
            die(f"bundled formula {formula} ({', '.join(dylibs)}) has no CPE mapping"
                " - add it to FORMULA_CPE in native_inventory.py")
        vendor, product = FORMULA_CPE[formula]
        comps.append(component(formula, version, f"pkg:generic/{formula}@{version}",
                               cpe(vendor, product, version),
                               {"source": "homebrew", "dylibs": ",".join(dylibs)}))
    return comps


def header_version(path):
    with open(path, errors="replace") as fh:
        text = fh.read()
    m = re.search(r'#define\s+CPPHTTPLIB_VERSION\s+"([\d.]+)"', text)
    if m:
        return m.group(1)
    parts = [re.search(rf"#define\s+NLOHMANN_JSON_VERSION_{k}\s+(\d+)", text)
             for k in ("MAJOR", "MINOR", "PATCH")]
    if all(parts):
        return ".".join(p.group(1) for p in parts)
    die(f"{path}: no version macro found")


def vendored_headers(src_dir):
    comps = []
    for fname, (name, vendor, product, ns) in VENDORED.items():
        path = os.path.join(src_dir, fname)
        if not os.path.isfile(path):
            die(f"vendored header {path} missing - update VENDORED in native_inventory.py")
        version = header_version(path)
        comps.append(component(name, version, f"pkg:github/{ns}/{name}@v{version}",
                               cpe(vendor, product, version),
                               {"source": "vendored", "path": path}))
    return comps


def llama_server_path(repo):
    """MATRIX_LLAMA_SERVER, else the stack default (DATA/config/stack-defaults.json)."""
    with open(os.path.join(repo, "DATA/config", "stack-defaults.json")) as fh:
        defaults = json.load(fh)
    default = os.environ.get("MATRIX_PREFIX", defaults["prefix"]) + defaults["llamaServer"]["suffix"]
    return os.environ.get("MATRIX_LLAMA_SERVER", default)


def llama_server(repo):
    binary = llama_server_path(repo)
    if not os.path.isfile(binary):
        die(f"llama-server not found at {binary} - production serves models with it;"
            " build it (ccc_scripts/llama.sh) or set MATRIX_LLAMA_SERVER")
    return llama_component(binary)


def llama_component(binary):
    """llama.cpp as one component, versioned by the binary's own build number."""
    proc = subprocess.run([binary, "--version"], capture_output=True, text=True)
    out = proc.stdout + proc.stderr
    # "version: 9754 (52b3df002)" before b12xxx; "version: 0.8.0-dev (build 12062, commit 29c720eaf)" after
    m = (re.search(r"\(build\s+(\d+),\s*commit\s+([0-9a-f]+)\)", out)
         or re.search(r"version:\s*(\d+)\s*\(([0-9a-f]+)\)", out))
    if not m:
        die(f"{binary} --version: unrecognised output {out[:200]!r}")
    build = f"b{m.group(1)}"
    return [component("llama.cpp", build, f"pkg:github/ggml-org/llama.cpp@{build}",
                      cpe("ggml", "llama.cpp", build),
                      {"source": "built from source", "commit": m.group(2), "path": binary})]


def native_components(repo, dist):
    src = os.path.join(repo, "COMPUTE", "cpp", "yyyyy", "cpp_core", "src")
    return bundled_libs(dist) + vendored_headers(src) + llama_server(repo)
