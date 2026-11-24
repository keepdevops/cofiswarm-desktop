#!/usr/bin/env python3
"""Backfill past in-session agent responses into the RAG store.

The RAG store is normally fed live by the coordinator/orchestrate dispatch
paths (keyed ``agent://<session_id>/<agent_id>``). Sessions that ran before
that wiring existed live only in ``sessions.json``. This script replays them
into the same ``/ingest-agent`` endpoint so historical results become retrievable.

Runs made with "Save answers" off, and runs the user stopped, are marked
``save_to_rag: false`` and skipped, as are engine failures stored as an agent's
text and bare SHIP / REWRITE verdicts. Runs recorded before that mark existed carry no mark and are still
backfilled, even if saving was off or the run was stopped.

It is idempotent: the sidecar dedupes by content hash and re-keys the same
``agent://`` path in place, so re-running never creates duplicates.

Dry-run by default — prints what *would* be sent. Pass ``--apply`` to ingest.

  python3 ccc_scripts/rag-backfill-sessions.py                 # dry run
  python3 ccc_scripts/rag-backfill-sessions.py --apply         # ingest
  python3 ccc_scripts/rag-backfill-sessions.py --apply --since 2026-06-01

CLAUDE.md §2: validate inputs, log loudly, never swallow failures silently.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

logging.basicConfig(
    level=os.environ.get("RAG_BACKFILL_LOG", "INFO"),
    format="%(levelname)s %(message)s",
)
logger = logging.getLogger("rag-backfill")

_REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SESSIONS = os.path.join(_REPO, "sessions.json")
for _layer in ("COMPUTE", "DATA"):  # orchestration, cari_store
    _dir = os.path.join(_REPO, _layer)
    if _dir not in sys.path:
        sys.path.insert(0, _dir)
from orchestration.stack_ports import stack_port  # noqa: E402
from orchestration.orchestrate.agent_ingest import is_failure_text  # noqa: E402
from orchestration.modes._helpers.verdict import is_bare_verdict  # noqa: E402
from cari_store import SessionsRepo  # noqa: E402


def default_ingest_url() -> str:
    """RAG_INGEST_AGENT_URL, else the shared RAG ingest port on loopback."""
    explicit = os.environ.get("RAG_INGEST_AGENT_URL", "").strip()
    if explicit:
        return explicit
    return f"http://127.0.0.1:{stack_port('RAG_INGEST_PORT')}/ingest-agent"


def _post(url: str, payload: dict, timeout: float) -> dict:
    """POST one ingest payload, raising loudly on any non-2xx / transport error."""
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


# Some historical runs flattened a whole history entry into the `agents` map,
# leaking these non-agent keys (and any leading-underscore meta key). They must
# never reach the store as if they were agent output.
RESERVED_KEYS = frozenset({
    "prompt", "timestamp", "temperature", "final", "effective_prompt",
    "mode", "followup", "quality_pass", "parent_run_id", "run_id", "meta",
    "save_to_rag",
})


def opted_out(run) -> bool:
    """The run is marked as not to be saved. No mark means saved."""
    return isinstance(run, dict) and run.get("save_to_rag") is False


def count_opted_out(sessions: dict) -> int:
    return sum(opted_out(run) for sess in sessions.values() if isinstance(sess, dict)
               for run in sess.get("runs", []) or [])


def iter_responses(sessions: dict, *, min_chars: int):
    """Yield (session_id, agent_id, text) for every stored agent response.

    sessions.json maps session_id -> {runs: [{agents: {agent_id: text}, ...}]}.
    A later run for the same (session, agent) overwrites the earlier one in the
    store anyway, so we simply yield them in file order. Opted-out runs, metadata
    keys, engine failures, bare verdicts and too-short snippets are filtered out.
    """
    for sid, sess in sessions.items():
        if not isinstance(sess, dict):
            logger.warning("skipping malformed session %r (not an object)", sid)
            continue
        for run in sess.get("runs", []) or []:
            if opted_out(run):
                continue
            agents = run.get("agents") if isinstance(run, dict) else None
            if not isinstance(agents, dict):
                continue
            for agent_id, text in agents.items():
                if agent_id.startswith("_") or agent_id in RESERVED_KEYS:
                    continue
                if isinstance(text, str) and len(text.strip()) >= min_chars \
                        and not is_failure_text(text, agent_id) and not is_bare_verdict(text):
                    yield sid, agent_id, text


def _epoch_ms_after(sess: dict, since_ms: int | None) -> bool:
    if since_ms is None:
        return True
    ts = sess.get("updated_at") or sess.get("created_at") or 0
    return isinstance(ts, (int, float)) and ts >= since_ms


def main() -> int:
    p = argparse.ArgumentParser(prog="rag-backfill-sessions")
    p.add_argument("--sessions", default=DEFAULT_SESSIONS,
                   help=f"path to sessions.json (default: {DEFAULT_SESSIONS})")
    url_default = default_ingest_url()
    p.add_argument("--url", default=url_default,
                   help=f"ingest-agent endpoint (default: {url_default})")
    p.add_argument("--apply", action="store_true",
                   help="actually POST to the store (default: dry run)")
    p.add_argument("--since", default=None,
                   help="only sessions updated on/after this ISO date, e.g. 2026-06-01")
    p.add_argument("--min-chars", type=int, default=10,
                   help="skip agent responses shorter than this (default: 10)")
    p.add_argument("--timeout", type=float, default=60.0)
    args = p.parse_args()

    # The data layer owns sessions.json: SessionsRepo parses and schema-checks
    # it. It reads a missing file as an empty store; for a backfill that is a
    # wrong path, not "nothing to do", so it stays an error here.
    if not os.path.isfile(args.sessions):
        logger.error("cannot read sessions file %s: no such file", args.sessions)
        return 2
    try:
        sessions = SessionsRepo(Path(args.sessions)).load()
    except (OSError, ValueError) as exc:
        logger.error("cannot read sessions file %s: %s", args.sessions, exc)
        return 2

    since_ms = None
    if args.since:
        try:
            dt = datetime.fromisoformat(args.since).replace(tzinfo=timezone.utc)
            since_ms = int(dt.timestamp() * 1000)
        except ValueError as exc:
            logger.error("bad --since %r: %s", args.since, exc)
            return 2

    selected = {sid: s for sid, s in sessions.items()
                if isinstance(s, dict) and _epoch_ms_after(s, since_ms)}
    pairs = list(iter_responses(selected, min_chars=args.min_chars))
    logger.info("%d sessions selected, %d agent responses to ingest%s",
                len(selected), len(pairs), "" if args.apply else " (DRY RUN)")
    logger.info("%d run(s) skipped: marked as not to be saved", count_opted_out(selected))

    if not args.apply:
        for sid, agent_id, text in pairs[:10]:
            logger.info("  would ingest agent://%s/%s (%d chars)", sid, agent_id, len(text))
        if len(pairs) > 10:
            logger.info("  ... and %d more", len(pairs) - 10)
        logger.info("re-run with --apply to ingest")
        return 0

    sent = skipped = errors = 0
    for sid, agent_id, text in pairs:
        try:
            res = _post(args.url, {"session_id": sid, "agent_id": agent_id,
                                   "response": text}, args.timeout)
            if res.get("duplicate_of"):
                skipped += 1
            else:
                sent += 1
        except (urllib.error.URLError, OSError, ValueError) as exc:
            errors += 1
            logger.error("ingest agent://%s/%s failed: %s", sid, agent_id, exc)

    logger.info("done: %d ingested, %d deduped, %d errors", sent, skipped, errors)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
