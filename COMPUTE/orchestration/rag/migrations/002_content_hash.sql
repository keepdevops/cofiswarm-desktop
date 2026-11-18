-- Content-hash dedup: each chunk carries its document's sha256 in
-- metadata->>'content_hash'. This expression index makes the
-- "does identical content already exist under another source_path?"
-- lookup an index scan instead of a seq scan over every chunk.
CREATE INDEX IF NOT EXISTS chunks_content_hash
    ON chunks ((metadata ->> 'content_hash'));
