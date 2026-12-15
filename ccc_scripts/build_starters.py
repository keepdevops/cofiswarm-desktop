#!/usr/bin/env python3
"""Write the Mac starter setups beside dist/config/default.json.

    build_starters.py DIST_CONFIG_DIR

Each setup is the shipped default roster with some agents placed differently,
so prompts and descriptions stay the same in every one. These are not roster
profiles (DATA/config/rosters/): a shipped profile would change what
`brewctl up --engine` picks on a developer's machine.
"""
from __future__ import annotations

import logging
import sys
from pathlib import Path

_REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_REPO / "DATA"))
from cari_store import SwarmConfigRepo  # noqa: E402
from cari_store.mac_starters_repo import MacStartersRepo, Placement  # noqa: E402

logging.basicConfig(level=logging.INFO, format="[build_starters] %(message)s")
log = logging.getLogger(__name__)

# Everything that says where an agent runs; a setup replaces all of it.
PLACEMENT_KEYS = set(Placement.model_fields) | {"extra_args"}


def apply(agents: list[dict], groups) -> list[dict]:
    named = {n: g.placement for g in groups for n in g.agents if n != "*"}
    rest = next((g.placement for g in groups if "*" in g.agents), None)
    missing = sorted(set(named) - {a["name"] for a in agents})
    if missing:
        log.warning("the default roster has no agent named: %s", ", ".join(missing))
    out = []
    for agent in agents:
        placement = named.get(agent["name"], rest)
        if placement is None:
            out.append(agent)
            continue
        kept = {k: v for k, v in agent.items() if k not in PLACEMENT_KEYS}
        out.append({**kept, **placement.model_dump(exclude_none=True), "extra_args": []})
    return out


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        log.error("usage: build_starters.py DIST_CONFIG_DIR")
        return 2
    out_dir = Path(argv[0])
    base = SwarmConfigRepo(out_dir / "default.json").load()
    for name, setup in MacStartersRepo.in_project(_REPO).load().items():
        SwarmConfigRepo(out_dir / f"{name}.json").save({**base, "agents": apply(base["agents"], setup.groups)})
        log.info("wrote %s.json", name)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
