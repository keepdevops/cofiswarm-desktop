# pgvector image and RAG operations

Split out of the root `CLAUDE.md`, which holds the rules that apply everywhere.

The image is **built locally** (`ccc_docker/pgvector/Dockerfile`: PostgreSQL 16 on Alpine + pgvector
from a checksummed tarball, no `gosu`, runs as uid 70), not pulled — every upstream
`pgvector/pgvector` tag is Debian-based and carried unfixable HIGH/CRITICAL CVEs. Its data lives in
the `matrix-rag_pgvector_data_alpine` volume. A store still on the old Debian volume
(`matrix-rag_pgvector_data`) must be moved with `ccc_scripts/pgvector-migrate.sh` (stack down;
dump + restore + row-count check, old volume kept); `rag-docker-compose.sh up` refuses to start an
empty store over an un-migrated one.

RAG ops go through `brewctl rag`: `index` · `query` · `sources` · `delete` · `purge-files` · `health` · `export`.
`brewctl rag export <session> -o FILE` writes one swarm session's agent notes as Markdown (read-only)
for OpenHands to build from; see `docs/rag-history-only.md`.
`brewctl rag index` additionally requires `RAG_ALLOW_FILE_INGEST=1`.
