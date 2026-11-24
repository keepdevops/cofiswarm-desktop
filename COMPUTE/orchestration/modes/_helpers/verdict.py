"""A critic's verdict: the Ship rule and the bare-verdict rule of graph_verdict.h.

ASCII only, like the C++ rule, so no str.strip() or str.upper() without a set:
both also take Unicode characters. The two must agree on every reply.
"""
from __future__ import annotations

_WHITESPACE = " \t\r\n\f\v"
# The whitespace and markdown / quote marks models put round a word.
_MARKS = _WHITESPACE + "*_\"'`"
_OPEN, _CLOSE = "<think>", "</think>"


def _without_think(reply: str) -> str:
    """The reply after one leading think block; empty when it never closes."""
    body = reply.lstrip(_WHITESPACE)
    if not body.startswith(_OPEN):
        return reply
    return body[len(_OPEN):].partition(_CLOSE)[2]


def _whole_reply(reply: str) -> str:
    """The reply without its think block, marks and full stop, uppercased; empty unless ASCII."""
    text = _without_think(reply).strip(_MARKS)
    if text.endswith((".", "!")):
        text = text[:-1].strip(_MARKS)  # "**SHIP**." keeps its marks inside the full stop
    return text.upper() if text.isascii() else ""


def is_ship(reply: str) -> bool:
    """True only when SHIP is the whole reply ("SHIP after fixing X" is not a pass)."""
    return _whole_reply(reply) == "SHIP"


def is_bare_verdict(reply: str) -> bool:
    """SHIP or REWRITE is the whole reply: nothing in it to remember (``graph_verdict::is_bare``)."""
    return _whole_reply(reply) in ("SHIP", "REWRITE")
