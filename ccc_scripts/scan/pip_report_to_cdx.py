#!/usr/bin/env python3
"""Convert a `pip install --dry-run --report` JSON into a CycloneDX SBOM.

requirements.txt pins only the direct dependencies; the report is the full
transitive set pip would install today, which is what a production venv gets.

    pip_report_to_cdx.py REPORT.json OUT.cdx.json LABEL
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdx import component, die, write_bom  # noqa: E402


def normalise(name):
    # PEP 503: purls use the normalised project name
    return name.lower().replace("_", "-").replace(".", "-")


def components_from_report(path):
    try:
        with open(path) as fh:
            report = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        die(f"cannot read pip report {path}: {exc}")
    installs = report.get("install") if isinstance(report, dict) else None
    if not isinstance(installs, list) or not installs:
        die(f"{path}: no 'install' list - not a pip --report file, or nothing resolved")
    comps = []
    for item in installs:
        meta = item.get("metadata") if isinstance(item, dict) else None
        name = meta.get("name") if isinstance(meta, dict) else None
        version = meta.get("version") if isinstance(meta, dict) else None
        if not isinstance(name, str) or not isinstance(version, str):
            die(f"{path}: install entry without metadata.name/version: {item!r:.200}")
        comps.append(component(name, version, f"pkg:pypi/{normalise(name)}@{version}",
                               props={"direct": item.get("requested", False)}))
    return comps


def main(argv):
    if len(argv) != 4:
        die(f"usage: {argv[0]} REPORT.json OUT.cdx.json LABEL")
    write_bom(argv[2], components_from_report(argv[1]), argv[3])


if __name__ == "__main__":
    main(sys.argv)
