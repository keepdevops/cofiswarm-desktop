#!/usr/bin/env bash
# Move the RAG store from the old Debian pgvector volume to the Alpine one.
#
# ccc_docker/pgvector switched from pulling pgvector/pgvector:pg16 (Debian,
# uid 999, glibc) to building PostgreSQL 16 on Alpine (uid 70, musl). The data
# directory cannot be reused across that change, so the store goes over with a
# logical dump instead:
#
#   1. start the OLD volume in a throwaway Debian container, record row counts,
#      pg_dump -Fc to ~/.matrix/pgvector-migrate/  (kept: a second backup)
#   2. compose up the new image on the NEW volume (migrations replay)
#   3. pg_restore --clean into it in one transaction, and compare row counts
#
# The old volume is never modified or deleted. Stop the stack first
# (./ccc_scripts/brewctl down): the RAG sidecar holds connections to the store.
#
#   bash ccc_scripts/pgvector-migrate.sh
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 1
PROJECT="${RAG_PG_PROJECT:-matrix-rag}"
CONTAINER="${RAG_PG_CONTAINER:-matrix-pgvector}"
OLD_VOLUME="${PROJECT}_pgvector_data"
NEW_VOLUME="${PROJECT}_pgvector_data_alpine"
OLD_IMAGE="${RAG_PG_OLD_IMAGE:-pgvector/pgvector:pg16}"
TMP="${CONTAINER}-legacy"
PGUSER_=matrix
PGDB=matrix_rag
OUT_DIR="$HOME/.matrix/pgvector-migrate"

die() { echo "FATAL: $1" >&2; docker rm -f "$TMP" >/dev/null 2>&1; exit "${2:-1}"; }
log() { echo "[pgvector-migrate] $*"; }

wait_ready() {  # container
    for _ in $(seq 1 90); do
        docker exec "$1" pg_isready -U "$PGUSER_" -d "$PGDB" >/dev/null 2>&1 \
          && docker exec "$1" psql -U "$PGUSER_" -d "$PGDB" -Atc 'select 1' >/dev/null 2>&1 \
          && return 0
        sleep 1
    done
    docker logs --tail 20 "$1" >&2
    return 1
}

row_counts() {  # container -> "schema.table count" lines, exact (not n_live_tup)
    docker exec "$1" psql -U "$PGUSER_" -d "$PGDB" -At -c "
      select format('select %L || '' '' || count(*) from %I.%I', n.nspname||'.'||c.relname, n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema')
      order by 1" \
    | while read -r q; do docker exec "$1" psql -U "$PGUSER_" -d "$PGDB" -Atc "$q"; done
}

command -v docker >/dev/null 2>&1 || die "docker not found on PATH" 2
docker volume inspect "$OLD_VOLUME" >/dev/null 2>&1 \
  || die "no old volume $OLD_VOLUME - nothing to migrate (a fresh install needs no migration)" 2
docker volume inspect "$NEW_VOLUME" >/dev/null 2>&1 \
  && die "new volume $NEW_VOLUME already exists - migration already done? Remove it deliberately first if you want to redo it" 2
# [r]: never matches a command line that merely contains this pattern
pgrep -f "[r]ag-ingest-server\.py" >/dev/null \
  && die "the RAG sidecar is running - stop the stack first: ./ccc_scripts/brewctl down" 2

mkdir -p "$OUT_DIR" || die "cannot create $OUT_DIR"
dump="$OUT_DIR/${PGDB}-$(date +%Y%m%d-%H%M%S).dump"

log "stopping the current pgvector container (volumes kept)"
bash "$REPO/ccc_scripts/rag-docker-compose.sh" down || die "compose down failed"

log "1/3 reading $OLD_VOLUME with $OLD_IMAGE"
docker rm -f "$TMP" >/dev/null 2>&1
docker run -d --name "$TMP" -e POSTGRES_PASSWORD=matrix \
    -v "$OLD_VOLUME:/var/lib/postgresql/data" "$OLD_IMAGE" >/dev/null \
  || die "cannot start $OLD_IMAGE on $OLD_VOLUME"
wait_ready "$TMP" || die "old store did not come up"
before="$(row_counts "$TMP")" || die "cannot count rows in the old store"
[ -n "$before" ] || die "old store has no tables - refusing to migrate an empty store"
echo "$before" | sed 's/^/    /'
docker exec "$TMP" pg_dump -U "$PGUSER_" -d "$PGDB" -Fc > "$dump" || die "pg_dump failed"
[ -s "$dump" ] || die "pg_dump wrote nothing"
docker rm -f "$TMP" >/dev/null
log "    dump: $dump ($(du -h "$dump" | cut -f1))"

log "2/3 starting the Alpine store on $NEW_VOLUME"
RAG_PG_MIGRATING=1 bash "$REPO/ccc_scripts/rag-docker-compose.sh" up || die "compose up failed"
bash "$REPO/ccc_scripts/rag-docker-compose.sh" wait || die "new store not ready"

log "3/3 restoring"
# The new store was seeded with every migration, so it can hold tables the old one
# predates (003: lessons, lesson_votes). pg_restore --clean cannot drop the vector
# extension under them, and the row counts would differ. They are empty: drop them,
# and the sidecar's start-up migrations recreate them.
fresh="$(row_counts "$CONTAINER")" || die "cannot count rows in the new store"
extra=""
while read -r table count; do
    [ -n "$table" ] || continue
    echo "$before" | cut -d' ' -f1 | grep -Fxq "$table" && continue
    [ "$count" = 0 ] || die "new store's $table is not in the old store but has $count rows - refusing to drop it"
    extra="${extra:+$extra, }$table"
done <<< "$fresh"
if [ -n "$extra" ]; then
    log "    newer than the old store, recreated at the next start: $extra"
    docker exec "$CONTAINER" psql -U "$PGUSER_" -d "$PGDB" -v ON_ERROR_STOP=1 -Atqc "DROP TABLE $extra" \
      || die "cannot drop $extra from the new store"
fi
docker exec -i "$CONTAINER" pg_restore -U "$PGUSER_" -d "$PGDB" \
    --clean --if-exists --no-owner --single-transaction --exit-on-error < "$dump" \
  || die "pg_restore failed - the new store was left as initialised; the dump is at $dump"
after="$(row_counts "$CONTAINER")" || die "cannot count rows in the new store"
if [ "$before" != "$after" ]; then
    echo "  before:"; echo "$before" | sed 's/^/    /'
    echo "  after:";  echo "$after"  | sed 's/^/    /'
    die "row counts differ after restore - dump kept at $dump, old volume untouched"
fi
log "row counts match:"
echo "$after" | sed 's/^/    /'
log "done. Old volume $OLD_VOLUME and $dump are kept as backups."
