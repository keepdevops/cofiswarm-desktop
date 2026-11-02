#!/usr/bin/env python3
"""Host-side half of the payload scan: what the Linux scanner container cannot see.

Runs on the Mac before the container (cofiswarm-ansible-scan.sh calls it) and
writes into OUT_DIR:
  native.cdx.json        bundled dylibs, vendored C++ headers, llama.cpp
  runtime.cdx.json       node + python3 a production install runs on
  python-macos.cdx.json  full transitive Python set pip resolves for macOS

    inventory_host.py [--repo DIR] [--dist DIR] [--out DIR]
"""
import argparse
import os
import platform
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdx import component, die, log, write_bom  # noqa: E402
from native_inventory import cpe, native_components  # noqa: E402
from pip_report_to_cdx import components_from_report  # noqa: E402


def runtime_components(python):
    comps = []
    node = shutil.which("node")
    if not node:
        die("node not on PATH - cofiswarm-desktop needs Node >= 22")
    out = subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip()
    m = re.fullmatch(r"v(\d+\.\d+\.\d+)", out)
    if not m:
        die(f"{node} --version: unrecognised output {out!r}")
    comps.append(component("node", m.group(1), f"pkg:generic/node@{m.group(1)}",
                           cpe("nodejs", "node.js", m.group(1)), {"path": node}))
    out = subprocess.run([python, "-c", "import platform;print(platform.python_version())"],
                         capture_output=True, text=True).stdout.strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", out):
        die(f"{python}: cannot read interpreter version (got {out!r})")
    comps.append(component("python", out, f"pkg:generic/python@{out}",
                           cpe("python", "python", out), {"path": python}))
    return comps


def python_macos(python, requirements, out_dir):
    report = os.path.join(out_dir, "pip-report-macos.json")
    cmd = [python, "-m", "pip", "install", "--dry-run", "--ignore-installed", "--quiet",
           "--report", report, "-r", requirements]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        die(f"pip could not resolve {requirements}:\n{proc.stderr[-2000:]}")
    return components_from_report(report)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--repo", default=os.path.abspath(os.path.join(here, "..", "..")))
    ap.add_argument("--dist", default=None, help="payload dir (default REPO/dist)")
    ap.add_argument("--out", default=None, help="default REPO/build_reports/host")
    ap.add_argument("--python", default=shutil.which("python3"),
                    help="interpreter install.sh would use (default: python3 on PATH)")
    args = ap.parse_args()
    dist = args.dist or os.path.join(args.repo, "dist")
    out = args.out or os.path.join(args.repo, "build_reports", "host")

    if platform.system() != "Darwin" or platform.machine() != "arm64":
        die("host inventory covers the Apple Silicon bundle only (otool + Homebrew Cellar)")
    requirements = os.path.join(dist, "python", "requirements.txt")
    if not os.path.isfile(requirements):
        die(f"{requirements} missing - run ccc_scripts/build-dist.sh first")
    if not args.python:
        die("python3 not on PATH")
    os.makedirs(out, exist_ok=True)

    write_bom(os.path.join(out, "native.cdx.json"), native_components(args.repo, dist), "native")
    write_bom(os.path.join(out, "runtime.cdx.json"), runtime_components(args.python), "runtime")
    write_bom(os.path.join(out, "python-macos.cdx.json"),
              python_macos(args.python, requirements, out), "python-macos")
    log("host inventory complete")


if __name__ == "__main__":
    main()
