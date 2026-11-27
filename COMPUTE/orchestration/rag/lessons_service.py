"""The sidecar's lesson routes. service.make_app registers them, so the origin/Host
gate and the body limit are the ones every other sidecar route has.

    POST   /lessons            {run_id, session_id, mode, prompt, lesson}
    GET    /lessons            [?limit=&offset=]
    DELETE /lessons/{run_id}
    POST   /lessons/search     {query, max_distance, k=3}
    PUT    /lessons/votes      {voter_run_id, lesson_run_ids, verdict: "up"|"down"|null}

Logs carry ids and lengths, never prompt or lesson text.
"""
from __future__ import annotations

import asyncio
import logging

from aiohttp import web

from . import lessons_request as req
from .chunker import EMBED_TOKEN_LIMIT
from .lessons_request import MAX_QUERY_CHARS  # noqa: F401  (re-exported)
from .lessons_store import LessonsStore, error_kind

logger = logging.getLogger(__name__)

# The embedder (bge-base) reads 512 tokens: llama-server rejects more with a 500, MLX
# drops the rest. Prose is about 6 characters a token, so this keeps all of the window
# for any real text and stops a 4 MB prompt from being tokenized to use its start.
EMBED_MAX_CHARS = EMBED_TOKEN_LIMIT * 16


def _bounded(text: str, count_tokens) -> str:
    """The start of TEXT that fits the embedder, by its own tokenizer when it has one.
    Blocking (an HTTP call per count): run it in a thread."""
    text = text.strip()[:EMBED_MAX_CHARS]
    if count_tokens is None:
        return text
    for _ in range(8):
        tokens = count_tokens(text)
        if tokens <= EMBED_TOKEN_LIMIT:
            return text
        text = text[: max(1, int(len(text) * 0.9 * EMBED_TOKEN_LIMIT / tokens))]
    # Uneven text can defeat the proportional cut. One character is at most four
    # tokens (its UTF-8 bytes), and two more are [CLS] and [SEP].
    return text[: (EMBED_TOKEN_LIMIT - 2) // 4]


async def _embed(app: web.Application, text: str, what: str) -> list[float]:
    """TEXT's vector, or a 500 like /retrieve's. The embedders log their own detail."""
    embedder = app["embedder"]
    try:
        text = await asyncio.to_thread(_bounded, text, getattr(embedder, "count_tokens", None))
        [vec] = await embedder.embed([text])
    except Exception as exc:
        logger.error("lessons: embed for %s (%d chars) failed: %s", what, len(text), error_kind(exc))
        raise web.HTTPInternalServerError(reason="embed error")
    return vec


def _database_error(what: str, exc: Exception) -> web.HTTPException:
    logger.error("lessons: %s failed: %s", what, error_kind(exc))
    return web.HTTPInternalServerError(reason=f"lessons database error: {error_kind(exc)}")


async def handle_add(request: web.Request) -> web.Response:
    body = await req.json_object(request)
    run_id = req.identifier(body.get("run_id"), "run_id")
    session_id = req.identifier(body.get("session_id"), "session_id", empty_ok=True)
    mode = req.identifier(body.get("mode"), "mode")
    prompt = req.prose(body.get("prompt"), "prompt")
    lesson = req.lesson_text(body.get("lesson"))
    vec = await _embed(request.app, prompt, f"run {run_id!r}")
    try:
        await request.app["lessons"].upsert(run_id=run_id, session_id=session_id, mode=mode,
                                            prompt=prompt, lesson=lesson, embedding=vec)
    except Exception as exc:
        raise _database_error(f"saving {run_id!r}", exc)
    logger.info("lessons: saved %r (prompt %d, lesson %d chars)", run_id, len(prompt), len(lesson))
    return web.json_response({"run_id": run_id})


async def handle_search(request: web.Request) -> web.Response:
    body = await req.json_object(request)
    query = req.prose(body.get("query"), "query", maximum=MAX_QUERY_CHARS)
    k = req.k_value(body.get("k", 3))
    max_distance = req.distance(body.get("max_distance"))
    vec = await _embed(request.app, query, "search")
    try:
        hits = await request.app["lessons"].search(vec, k=k, max_distance=max_distance)
    except Exception as exc:
        raise _database_error("search", exc)
    return web.json_response({"lessons": hits})


async def handle_votes(request: web.Request) -> web.Response:
    """Answer {applied, skipped}. Skipped: lessons that do not exist, and the voter's own
    (the one entry equal to voter_run_id, so one list says which is which)."""
    body = await req.json_object(request)
    voter = req.identifier(body.get("voter_run_id"), "voter_run_id")
    ids = req.lesson_ids(body.get("lesson_run_ids"))
    verdict = req.verdict(body)
    try:
        found = await request.app["lessons"].vote(voter, ids, verdict)
    except Exception as exc:
        raise _database_error(f"votes of {voter!r}", exc)
    skipped = [i for i in ids if i not in found]
    if skipped:
        logger.warning("lessons: votes of %r skipped %d unknown or own lesson(s): %r",
                       voter, len(skipped), skipped[:5])
    return web.json_response({"applied": [i for i in ids if i in found], "skipped": skipped})


async def handle_list(request: web.Request) -> web.Response:
    limit = req.page_value(request, "limit", default=req.DEFAULT_PAGE, minimum=1,
                           maximum=req.MAX_PAGE)
    offset = req.page_value(request, "offset", default=0, minimum=0)
    try:
        rows, total = await request.app["lessons"].page(limit=limit, offset=offset)
    except Exception as exc:
        raise _database_error("list", exc)
    return web.json_response({"lessons": rows, "total": total, "limit": limit, "offset": offset})


async def handle_delete(request: web.Request) -> web.Response:
    run_id = req.identifier(request.match_info["run_id"], "run_id")
    try:
        deleted = await request.app["lessons"].delete(run_id)
    except Exception as exc:
        raise _database_error(f"deleting {run_id!r}", exc)
    return web.json_response({"deleted": deleted})


def register_lessons(app: web.Application) -> None:
    """Add the routes and the store they use, on the app's own PgVectorStore."""
    app["lessons"] = LessonsStore(app["store"])
    app.router.add_post("/lessons", handle_add)
    app.router.add_get("/lessons", handle_list)
    app.router.add_post("/lessons/search", handle_search)
    app.router.add_put("/lessons/votes", handle_votes)
    app.router.add_delete("/lessons/{run_id}", handle_delete)
