"""Minimal CycloneDX 1.5 writer shared by the payload-scan helpers (stdlib only).

Grype matches C/C++ components by CPE and language packages by purl; Trivy by
purl only. Every component therefore carries a purl, and a CPE where NVD
tracks the project under one.
"""
import datetime
import json
import sys
import uuid


def log(msg):
    print(f"[scan] {msg}", file=sys.stderr)


def die(msg):
    log(f"ERROR: {msg}")
    sys.exit(1)


def component(name, version, purl, cpe=None, props=None):
    if not name or not version:
        die(f"component needs a name and version, got {name!r} {version!r}")
    comp = {
        "type": "library",
        "bom-ref": purl,
        "name": name,
        "version": version,
        "purl": purl,
    }
    if cpe:
        comp["cpe"] = cpe
    if props:
        comp["properties"] = [{"name": k, "value": str(v)} for k, v in props.items()]
    return comp


def write_bom(path, components, label):
    if not components:
        die(f"{label}: refusing to write an empty SBOM to {path}")
    bom = {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "serialNumber": f"urn:uuid:{uuid.uuid4()}",
        "version": 1,
        "metadata": {
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "component": {"type": "application", "name": f"cofiswarm-desktop:{label}"},
        },
        "components": components,
    }
    with open(path, "w") as fh:
        json.dump(bom, fh, indent=2)
    log(f"{label}: {len(components)} components -> {path}")
