"""Result aggregation, table rendering and JSONL persistence.

Every benchmark in this package produces a list of flat dicts (one per run) and
hands them here. Keeping formatting out of the measurement code means a run that
produces a surprising table can be re-rendered from `results.jsonl` without
re-measuring on a busy GPU.
"""
from __future__ import annotations

import json
import logging
import statistics
from pathlib import Path
from typing import Any, Iterable, Sequence

logger = logging.getLogger(__name__)


def median(rows: Iterable[dict], key: str) -> float:
    """Median of `key` across rows, ignoring None. 0.0 when nothing is present.

    None is skipped rather than coerced to 0 because a missing time-to-first-token
    means "no token event arrived", and averaging that in as zero would report a
    failed run as an infinitely fast one.
    """
    vals = [r[key] for r in rows if r.get(key) is not None]
    return float(statistics.median(vals)) if vals else 0.0


def stdev(rows: Iterable[dict], key: str) -> float:
    vals = [r[key] for r in rows if r.get(key) is not None]
    return float(statistics.stdev(vals)) if len(vals) > 1 else 0.0


def write_jsonl(path: Path, rows: Sequence[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, default=str) + "\n")
    logger.info("wrote %d raw result rows to %s", len(rows), path)


def table(headers: Sequence[str], rows: Sequence[Sequence[Any]],
          aligns: Sequence[str] | None = None) -> str:
    """Fixed-width text table. `aligns` entries are 'l' or 'r' (default right)."""
    cells = [[_fmt(c) for c in row] for row in rows]
    widths = [len(h) for h in headers]
    for row in cells:
        for i, cell in enumerate(row):
            if i < len(widths):
                widths[i] = max(widths[i], len(cell))
    aligns = list(aligns or []) + ["r"] * (len(headers) - len(aligns or []))

    def line(values: Sequence[str]) -> str:
        out = []
        for i, val in enumerate(values):
            out.append(val.ljust(widths[i]) if aligns[i] == "l"
                       else val.rjust(widths[i]))
        return "  ".join(out).rstrip()

    sep = "  ".join("-" * w for w in widths)
    return "\n".join([line(list(headers)), sep] + [line(r) for r in cells])


def _fmt(value: Any) -> str:
    if value is None:
        return "-"
    if isinstance(value, float):
        return f"{value:.2f}" if abs(value) < 1000 else f"{value:.0f}"
    return str(value)


def banner(title: str) -> str:
    bar = "=" * max(12, len(title) + 8)
    return f"\n{bar}\n  {title}\n{bar}"


def failures(rows: Sequence[dict]) -> list[str]:
    """Collect every error string recorded across runs, for an explicit tail report.

    The tables report medians; a mode that errored on one of three reps still
    shows a plausible-looking median. This is what keeps that from passing
    silently.
    """
    out: list[str] = []
    for row in rows:
        for err in row.get("errors") or []:
            label = "/".join(str(row.get(k)) for k in ("target", "mode", "engine",
                                                       "agent", "prompt", "rep")
                             if row.get(k) is not None)
            out.append(f"{label}: {err}")
    return out
