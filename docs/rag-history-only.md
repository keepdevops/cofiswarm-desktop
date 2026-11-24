# RAG: History-Only Ingestion Policy

The RAG / pgvector store holds **session/chat history only** — agent responses
keyed `agent://<session_id>/<agent_id>`. Application source files (`.js`, `.py`,
`.md`, …) must never enter the vector store, so retrieval surfaces past agent
work, not the codebase.

## How history gets in

- **Live** — the coordinator/orchestrate dispatch paths POST agent responses to
  `/ingest-agent` (sidecar :8001), keyed `agent://<session>/<agent>`. Streamed answers are
  saved by default; clear "Save answers" in the UI, or send `save_to_rag: false`, to turn it off.
  A reply that is only a verdict (`SHIP` or `REWRITE`) is not saved, live or by backfill.
- **Backfill** — `ccc_scripts/rag-backfill-sessions.py` replays responses from
  `sessions.json` (sessions that ran before the wiring existed). It skips runs
  marked `save_to_rag: false` ("Save answers" off, or stopped); runs recorded
  before that mark existed carry none and are replayed. Dry-run by default; `--apply`
  to ingest. Idempotent: content-hash dedup + re-key in place, so re-running
  never duplicates.

## Enforcement (defense in depth)

1. **Launch default** — `brewctl up` no longer crawls the repo. Filesystem
   indexing happens only when `--index-path DIR` is passed with the env var below
   (`COMPUTE/orchestration/lifecycle/full.py`).
2. **Launch script** — `cofiswarm-2-launch.sh` calls `brewctl up --no-index`,
   asserted by a test so a regression fails CI.
3. **Store guard (unbypassable)** — `PgVectorStore.upsert_chunks`
   (`COMPUTE/orchestration/rag/store.py`) is the single chokepoint for both
   `/ingest-agent` and `brewctl rag index`. It drops any row whose
   `source_path` is not `agent://…` and logs the refusal (CLAUDE.md §2),
   short-circuiting without touching the DB when nothing remains.

## Escape hatch

Filesystem indexing is **opt-in** via an explicit env var:

```sh
RAG_ALLOW_FILE_INGEST=1 brewctl rag index path/to/dir
RAG_ALLOW_FILE_INGEST=1 brewctl up --index-path path/to/dir
```

Without `RAG_ALLOW_FILE_INGEST` set to a truthy value (`1`/`true`/`yes`/`on`),
`brewctl rag index` and `brewctl up --index-path` exit with an error, and the store
guard refuses non-history rows.

## Operations

```sh
brewctl rag sources                  # list ingested sources (should be all agent://)
brewctl rag purge-files              # dry-run: list non-history sources
brewctl rag purge-files --apply      # delete every chunk whose source_path is not agent://
brewctl rag health                   # probe pgvector connectivity
```

`purge-files` is the cleanup for a store that predates this policy (or any
accidental file ingest). It keeps `agent://…` history and removes everything
else.

## Plan in swarm, build in OpenHands

1. Plan the feature in the swarm, then find its **full** session ID
   (`sess_<epoch_ms>_<hex>`, e.g. `sess_1790621074694_1`). Prompt History shows only
   the first 8 characters, which every recent session shares. Either run
   `./ccc_scripts/brewctl rag sources` (it lists `agent://<session>/<agent>`, newest
   first), or run the export with a partial ID and pick yours from the candidate
   list it prints (time to the second, plus the agents in each session).
2. Export: `./ccc_scripts/brewctl rag export <session> -o <repo>/docs/swarm/<feature>.md`
3. Review and edit the file, then point OpenHands at it.

The export contains each agent's **latest** answer in that session, not the
conversation, and none of your prompts. An agent whose answer was byte-identical
to one already stored under another session was skipped at ingest, so it can be
missing; the file header lists the agents found. Output is unverified local-model
text, so treat it as a draft spec. `-o` refuses to overwrite an existing file
unless `--force`.
