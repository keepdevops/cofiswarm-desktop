# pgvector image and RAG operations

## Image

- Build it locally; do not pull it. Every upstream `pgvector/pgvector` tag is Debian-based and carried unfixable
  HIGH/CRITICAL CVEs. The `Dockerfile` is PostgreSQL 16 on Alpine + pgvector from a checksummed tarball, with no
  `gosu`, running as uid 70.
- Data lives in the `matrix-rag_pgvector_data_alpine` volume.
- Move a store on the old Debian volume (`matrix-rag_pgvector_data`) with `ccc_scripts/pgvector-migrate.sh`: stack
  down; dump + restore + row-count check; old volume kept. `rag-docker-compose.sh up` refuses to start an empty
  store over an un-migrated one.

## Operations

RAG ops go through `brewctl rag`: `index` · `query` · `sources` · `delete` · `purge-files` · `health` · `export`.

- `brewctl rag index` also requires `RAG_ALLOW_FILE_INGEST=1`.
- `brewctl rag export <session> -o FILE` writes one swarm session's agent notes as Markdown (read-only) for
  OpenHands to build from. See `docs/rag-history-only.md`.
