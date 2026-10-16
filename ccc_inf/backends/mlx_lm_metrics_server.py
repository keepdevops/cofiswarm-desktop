"""mlx_lm.server plus GET /kv: MLX memory and the prompt cache per session.

The proxy starts MLX agents with this script instead of `python -m mlx_lm
server`, passing the same arguments, so serving is mlx_lm's own code path;
only one read-only endpoint is added. The file name keeps "mlx_lm" so the
lifecycle reaper's SERVER_PATTERNS still nominate it, and the proxy's
`-X matrix_owner=` marker still proves ownership.

GET /kv returns:
  active_bytes / peak_bytes / cache_bytes   MLX allocator (mx.get_*_memory)
  prompt_cache.sequences / bytes            mlx_lm's LRUPromptCache totals
  prompt_cache.entries[]                    one per cached session: type,
                                            tokens, bytes, and `head`, the
                                            decoded start of the prompt, which
                                            the coordinator matches to an
                                            agent's system prompt
In-flight requests hold KV outside the prompt cache; that is in active_bytes.
"""
import json
import logging

import mlx.core as mx
import mlx_lm.server as srv

log = logging.getLogger("mlx_lm_metrics")
HEAD_TOKENS = 160   # enough to cover a chat template plus a system-prompt prefix


def _snapshot(items_fn, attempts=3):
    """Copy a deque the generation thread may be mutating."""
    for _ in range(attempts):
        try:
            return list(items_fn())
        except RuntimeError as e:   # "deque mutated during iteration"
            log.warning("prompt cache changed while reading, retrying: %s", e)
    log.error("prompt cache kept changing; reporting no entries this time")
    return []


def _entries(cache, tokenizer):
    out = []
    lru = cache._lru
    for ctype in lru._ordering:
        for model, tokens in _snapshot(lambda: lru._lrus[ctype]):
            try:
                entry = cache._trie.get(model, tokens)
            except Exception as e:
                log.warning("cache entry vanished before it could be read: %s", e)
                continue
            head = ""
            if tokenizer is not None:
                try:
                    head = tokenizer.decode(list(tokens[:HEAD_TOKENS]))
                except Exception as e:
                    log.warning("could not decode a cached prompt head: %s", e)
            out.append({"type": ctype, "tokens": len(tokens),
                        "bytes": int(entry.nbytes), "head": head})
    return out


def kv_report(handler):
    gen = handler.response_generator
    cache = gen.prompt_cache
    tokenizer = getattr(gen.model_provider, "tokenizer", None)
    return {
        "ok": True,
        "active_bytes": int(mx.get_active_memory()),
        "peak_bytes": int(mx.get_peak_memory()),
        "cache_bytes": int(mx.get_cache_memory()),
        "prompt_cache": {
            "sequences": len(cache),
            "bytes": int(cache.nbytes),
            "entries": _entries(cache, tokenizer),
        },
    }


_mlx_do_get = srv.APIHandler.do_GET


def do_GET(self):
    if self.path != "/kv":
        return _mlx_do_get(self)
    try:
        status, body = 200, kv_report(self)
    except Exception as e:
        log.exception("GET /kv failed")
        status, body = 500, {"ok": False, "error": str(e)}
    data = json.dumps(body).encode()
    self.send_response(status)
    self.send_header("Content-Type", "application/json")
    self.send_header("Content-Length", str(len(data)))
    self.end_headers()
    self.wfile.write(data)


srv.APIHandler.do_GET = do_GET

if __name__ == "__main__":
    srv.main()
