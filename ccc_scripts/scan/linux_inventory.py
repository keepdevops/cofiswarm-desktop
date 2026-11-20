#!/usr/bin/env python3
"""Linux half of the payload scan: runs ON a Linux install (container or host).

A Linux install is built from source (install-linux.sh), so its C/C++ surface
is whatever the distro and the build put there. This walks it the way the
loader does and names every piece by its owning distro package:

  native.cdx.json   the OS, each shared library proxy / coordinator /
                    llama-server load (ldd) as its distro package, the
                    vendored C++ headers, llama.cpp itself
  runtime.cdx.json  the node + python the stack runs on

Distro packages get pkg:deb / pkg:rpm / pkg:alpm purls with distro and source
(upstream) qualifiers, so Trivy and Grype match them against the distro's own
advisories. A library no package owns is an error, never a skipped component.
Stdlib only: the target needs nothing but python3.

    linux_inventory.py --repo DIR --out DIR [--bin-dir DIR] [--llama-server PATH]
                       [--node PATH] [--python PATH]
"""
import argparse
import glob
import os
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdx import component, die, log, write_bom  # noqa: E402
from native_inventory import cpe, llama_component, llama_server_path, vendored_headers  # noqa: E402

SKIP = ("linux-vdso.so", "linux-gate.so")  # kernel-provided, no file on disk


def run(cmd):
    proc = subprocess.run(cmd, capture_output=True, text=True)
    return proc.returncode, proc.stdout.strip()


def os_release():
    info = {}
    with open("/etc/os-release") as fh:
        for line in fh:
            k, _, v = line.strip().partition("=")
            info[k] = v.strip('"')
    if not info.get("ID") or not info.get("VERSION_ID"):
        die(f"/etc/os-release lacks ID/VERSION_ID: {info}")
    return info["ID"], info["VERSION_ID"]


def linked_libs(binary):
    """Absolute paths of every shared object `binary` loads, per ldd."""
    rc, out = run(["ldd", binary])
    if rc != 0:
        die(f"ldd {binary} failed: {out[:200]}")
    libs = []
    for line in out.splitlines():
        line = line.strip()
        if not line or line.startswith(SKIP) or "statically linked" in line:
            continue
        if "=> not found" in line:
            die(f"{binary}: {line} - the install is broken, fix it before scanning")
        m = re.search(r"=>\s*(/\S+)", line) or re.match(r"(/\S+)\s+\(", line)
        if not m:
            die(f"ldd {binary}: unrecognised line {line!r}")
        libs.append(m.group(1))
    return libs


def path_variants(path):
    # usrmerge: ldd reports /lib/... while the package database may hold /usr/lib/...
    real = os.path.realpath(path)
    out = [path, real]
    for p in (path, real):
        if p.startswith(("/lib/", "/lib64/")):
            out.append("/usr" + p)
        elif p.startswith(("/usr/lib/", "/usr/lib64/")):
            out.append(p[len("/usr"):])
    return list(dict.fromkeys(out))


def deb_owner(path):
    for p in path_variants(path):
        rc, out = run(["dpkg", "-S", p])
        # "pkg[:arch][, pkg2]: path" - skip "diversion by X from/to: path" lines
        owners = [ln.split(": ", 1)[0] for ln in out.splitlines()
                  if ": " in ln and not ln.startswith("diversion ")] if rc == 0 else []
        if owners:
            pkg = owners[0].split(",")[0].split(":")[0].strip()
            rc, meta = run(["dpkg-query", "-W", "-f",
                            "${Package}\t${Version}\t${Architecture}\t"
                            "${source:Package}\t${source:Version}", pkg])
            if rc != 0:
                die(f"dpkg-query {pkg} failed: {meta}")
            return meta.split("\t")
    return None


def rpm_owner(path):
    for p in path_variants(path):
        rc, out = run(["rpm", "-qf", "--qf", "%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}"
                       "\t%{ARCH}\t%{SOURCERPM}\n", p])
        if rc == 0 and out and "not owned" not in out:
            name, ver, arch, srpm = out.splitlines()[0].split("\t")
            src = re.sub(r"-[^-]+-[^-]+\.src\.rpm$", "", srpm)
            ver = re.sub(r"^0:", "", ver)  # epoch 0 is implied; py3.6-safe (no removeprefix)
            return [name, ver, arch, src, ver]
    return None


def alpm_owner(path):
    for p in path_variants(path):
        rc, out = run(["pacman", "-Qo", p])
        m = re.search(r"is owned by (\S+) (\S+)", out) if rc == 0 else None
        if m:
            return [m.group(1), m.group(2), os.uname().machine, m.group(1), m.group(2)]
    return None


def pkg_manager():
    if shutil.which("dpkg"):
        return deb_owner, "deb"
    if shutil.which("rpm"):
        return rpm_owner, "rpm"
    if shutil.which("pacman"):
        return alpm_owner, "alpm"
    die("no dpkg, rpm or pacman - cannot map files to packages")


def os_component():
    distro, version = os_release()
    return {"type": "operating-system", "bom-ref": f"os:{distro}@{version}",
            "name": distro, "version": version}


def pkg_component(meta, ptype, props):
    distro, version = os_release()
    name, ver, arch, src, src_ver = meta
    purl = f"pkg:{ptype}/{distro}/{name}@{ver}?arch={arch}&distro={distro}-{version}"
    if src and (src != name or src_ver != ver):
        purl += f"&upstream={src}@{src_ver}" if src_ver != ver else f"&upstream={src}"
    comp = component(name, ver, purl, None, {"source": f"{ptype} package", **props})
    # Trivy reads the source package from these (Debian/Ubuntu advisories are
    # filed against source packages, not the binary ones).
    comp["properties"] += [{"name": "aquasecurity:trivy:SrcName", "value": src or name},
                           {"name": "aquasecurity:trivy:SrcVersion", "value": src_ver or ver}]
    return comp


def package_components(binaries):
    owner, ptype = pkg_manager()
    pkgs, unowned = {}, []
    for binary in binaries:
        for lib in linked_libs(binary):
            meta = owner(lib)
            if not meta:
                unowned.append(f"{lib} (from {os.path.basename(binary)})")
                continue
            pkgs.setdefault(tuple(meta), set()).add(os.path.basename(lib))
    if unowned:
        die("libraries no package owns - install them from the distro, or they ship"
            " unscanned:\n  " + "\n  ".join(sorted(set(unowned))))
    comps = [os_component()] + [pkg_component(meta, ptype, {"libs": ",".join(sorted(libs))})
                                for meta, libs in sorted(pkgs.items())]
    log(f"{' '.join(os_release())}: {sum(len(v) for v in pkgs.values())} libraries"
        f" from {len(pkgs)} {ptype} packages")
    return comps


def runtime_component(name, binary, version, vendor, product):
    """A distro-packaged interpreter is that package (the distro backports fixes
    without changing the upstream version, so CPE matching would misfire); an
    upstream build (nvm's node, a python.org install) is matched by CPE."""
    owner, ptype = pkg_manager()
    meta = owner(os.path.realpath(binary))
    if meta:
        log(f"{name} {version}: {os.path.realpath(binary)} is {ptype} package {meta[0]} {meta[1]}")
        return pkg_component(meta, ptype, {"runtime": f"{name} {version}", "path": binary})
    return component(name, version, f"pkg:generic/{name}@{version}",
                     cpe(vendor, product, version), {"path": binary})


def newest_nvm_node():
    found = glob.glob(os.path.expanduser("~/.nvm/versions/node/v*/bin/node"))
    key = lambda p: [int(x) for x in re.findall(r"\d+", p.split("/node/v")[1])[:3]]
    return max(found, key=key) if found else None


def runtime_components(node, python):
    comps = []
    node = node or shutil.which("node") or newest_nvm_node()
    if not node:
        die("node not found (PATH or ~/.nvm) - cofiswarm-desktop needs Node >= 22; pass --node")
    rc, out = run([node, "--version"])
    m = re.fullmatch(r"v(\d+\.\d+\.\d+)", out) if rc == 0 else None
    if not m:
        die(f"{node} --version: unrecognised output {out!r}")
    comps.append(runtime_component("node", node, m.group(1), "nodejs", "node.js"))
    rc, out = run([python, "-c", "import platform;print(platform.python_version())"])
    if rc != 0 or not re.fullmatch(r"\d+\.\d+\.\d+", out):
        die(f"{python}: cannot read interpreter version (got {out!r})")
    comps.append(runtime_component("python", python, out, "python", "python"))
    return [os_component()] + comps


def default_python(repo):
    # The sidecars run from the repo's .venv, else the active conda env, else python3.
    for cand in (os.path.join(repo, ".venv", "bin", "python"),
                 os.path.join(os.environ.get("CONDA_PREFIX", "/nonexistent"), "bin", "python")):
        if os.access(cand, os.X_OK):
            return cand
    return shutil.which("python3") or die("no python3 on PATH; pass --python")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--repo", required=True, help="the cofiswarmdev checkout the install was built from")
    ap.add_argument("--out", required=True)
    ap.add_argument("--bin-dir", help="where proxy + coordinator live (default REPO/dist/bin)")
    ap.add_argument("--llama-server", help="default: MATRIX_LLAMA_SERVER or the stack default")
    ap.add_argument("--node")
    ap.add_argument("--python")
    a = ap.parse_args()
    if os.uname().sysname != "Linux":
        die("linux_inventory.py runs on the Linux install itself")
    bin_dir = a.bin_dir or os.path.join(a.repo, "dist", "bin")
    binaries = [os.path.join(bin_dir, b) for b in ("proxy", "coordinator")]
    llama = a.llama_server or llama_server_path(a.repo)
    for b in binaries + [llama]:
        if not os.access(b, os.X_OK):
            die(f"{b} missing or not executable - build the stack before scanning it")
    src = os.path.join(a.repo, "third_party")  # the vendored httplib.h and json.hpp
    os.makedirs(a.out, exist_ok=True)
    llama_comp = llama_component(llama)
    if int(llama_comp[0]["version"][1:]) < 1000:
        # The build number is llama.cpp's commit count: a shallow clone builds "b1".
        die(f"{llama} reports {llama_comp[0]['version']} - built from a shallow clone,"
            " so the version means nothing. Fix the clone and rebuild:\n"
            "  git -C <llama.cpp src> fetch --unshallow --filter=tree:0, then re-run"
            " install-linux.sh (or ccc_scripts/llama.sh)")
    write_bom(os.path.join(a.out, "native.cdx.json"),
              package_components(binaries + [llama]) + vendored_headers(src)
              + llama_comp, "linux-native")
    write_bom(os.path.join(a.out, "runtime.cdx.json"),
              runtime_components(a.node, a.python or default_python(a.repo)), "linux-runtime")


if __name__ == "__main__":
    main()
