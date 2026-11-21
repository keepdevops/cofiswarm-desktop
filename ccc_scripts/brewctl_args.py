"""brewctl's argument parser, split out of brewctl to keep it under the size limit.

Only the argparse declarations live here; brewctl.main() and every command
handler stay in brewctl, so tests that patch names on the brewctl module are
unaffected.
"""
from __future__ import annotations

import argparse
from pathlib import Path

from swarm_profiles import ENGINES, mlx_unsupported_reason


def _embedders() -> list[str]:
    """Embedders that can run here; llama is the Linux default, mlx is Apple-only."""
    return ["hash", "llama"] + ([] if mlx_unsupported_reason() else ["mlx"])


def build_parser(rag_default: str) -> argparse.ArgumentParser:
    """The full brewctl CLI. rag_default is the --embedder default (rag_embedder())."""
    p = argparse.ArgumentParser(prog="brewctl")
    sub = p.add_subparsers(dest="cmd", required=True)

    def add_engine_flags(sp: argparse.ArgumentParser) -> None:
        """--engine/--profile for the subcommands that spawn model engines."""
        sp.add_argument("--engine", choices=list(ENGINES), default=None,
                        help="stack-wide inference engine "
                             f"({'|'.join(ENGINES)}); resolves to that engine's "
                             "roster profile, activates it, and makes the choice "
                             "sticky for the next bare launch")
        sp.add_argument("--profile", metavar="NAME", default=None,
                        help="activate an exact roster from DATA/config/rosters/NAME/ "
                             "(a profile already fixes its own engine, so this is "
                             "mutually exclusive with --engine)")

    sub.add_parser("check", help="Show running llama-server processes")
    rp = sub.add_parser("reap", help="Kill orphaned llama-servers no live agent uses")
    rp.add_argument("--dry-run", action="store_true",
                    help="Show what would be killed without killing.")
    sub.add_parser("agents", help="List coordinator agents and backend overrides")
    mcp = sub.add_parser("mcp", help="Serve the optional MCP plugin on stdio (COMPUTE/plugins/cofiswarm_mcp)")
    mcp.add_argument("--allow-write", action="store_true",
                     help="Also expose configure / set_mode / clear_cache / shutdown_swarm")
    lch = sub.add_parser("launch", help="Start proxy + UI only")
    add_engine_flags(lch)
    sub.add_parser("shutdown", help="Stop UI, proxy, coordinator, workers")

    up = sub.add_parser("up", help="Bring up pgvector + sidecar + proxy + UI")
    up.add_argument("--no-rag", action="store_true",
                    help="Skip pgvector + ingest sidecar (proxy + UI only).")
    up.add_argument("--no-index", action="store_true",
                    help="Skip auto-indexing the repo on startup.")
    up.add_argument("--index-path", type=Path, default=None,
                    help="Directory to auto-index (requires "
                         "RAG_ALLOW_FILE_INGEST=1; off by default).")
    add_engine_flags(up)

    dn = sub.add_parser("down", help="Stop UI/proxy/coordinator/workers/sidecar")
    dn.add_argument("--full", action="store_true",
                    help="Also stop the pgvector docker stack.")

    rag = sub.add_parser("rag", help="RAG / pgvector ops")
    rag_sub = rag.add_subparsers(dest="rag_cmd", required=True)

    idx = rag_sub.add_parser(
        "index",
        help="Index a directory (requires RAG_ALLOW_FILE_INGEST=1)")
    idx.add_argument("path", type=Path)
    idx.add_argument("--embedder", choices=_embedders(), default=rag_default)

    qry = rag_sub.add_parser("query", help="Top-k retrieval")
    qry.add_argument("text")
    qry.add_argument("-k", type=int, default=3)
    qry.add_argument("--embedder", choices=_embedders(), default=rag_default)

    rag_sub.add_parser("sources", help="List ingested sources")

    dele = rag_sub.add_parser("delete", help="Remove all chunks for one source_path")
    dele.add_argument("source_path")

    purge = rag_sub.add_parser(
        "purge-files",
        help="Delete all non-history chunks (keeps only agent:// sources)")
    purge.add_argument("--apply", action="store_true",
                       help="Actually delete (default: dry run)")

    rag_sub.add_parser("health", help="Probe pgvector connectivity")

    exp = rag_sub.add_parser(
        "export",
        help="Write one session's agent notes as Markdown (read-only)")
    exp.add_argument("session", help="swarm session id")
    exp.add_argument("-o", "--output", type=Path, default=None,
                     help="output file (default: stdout)")
    exp.add_argument("--agents", default=None,
                     help="comma-separated agent names (default: all)")
    exp.add_argument("--force", action="store_true",
                     help="overwrite an existing output file")

    return p
